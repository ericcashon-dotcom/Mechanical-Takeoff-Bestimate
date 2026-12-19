/**
 * Run-time checks of everything the page sends to the main process
 * (docs/ARCHITECTURE.md section 12, rules 2, 5 and 8).
 *
 * The page is treated as possibly taken over by a hostile PDF, so the TypeScript types of
 * src/shared/ipc.ts are promises the page makes, not facts. Every handler in the main
 * process runs its arguments through these functions before it touches the file system.
 *
 * Each function is pure and never throws: it returns the checked value, or the reason it
 * was refused. This file must stay free of DOM and Node APIs.
 */
import { isIsoTimestamp, isValidId, parseTileKey, tileKey } from '../core/index';
import type { Id } from '../core/index';
import { CLOSE_ANSWERS, LOG_LEVELS } from './ipc';
import type { CloseAnswer, LogLevel, NewProjectRequest, PickedFile, ProjectHandle, TileKey, TileManifest, TileSetKey } from './ipc';

export type Checked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

const pass = <T>(value: T): Checked<T> => ({ ok: true, value });
const refuse = (reason: string): Checked<never> => ({ ok: false, reason });

/** The form of a project handle: `ph_` and 32 lower-case hex digits (128 random bits). */
export const PROJECT_HANDLE_FORM = /^ph_[0-9a-f]{32}$/;
/** The form of a picked-file token: `pf_` and 32 lower-case hex digits. */
export const PICKED_FILE_TOKEN_FORM = /^pf_[0-9a-f]{32}$/;
/** The form of a tile recipe id: exactly 16 lower-case hex digits (section 8.8). */
export const RECIPE_ID_FORM = /^[0-9a-f]{16}$/;
/** The extensions a stored source may have: the form rule V3 accepts (section 4). */
export const SOURCE_FILE_EXTENSIONS = ['pdf', 'png', 'jpg', 'tif'] as const;
/** The only tile-set file that is not a tile. */
export const TILE_MANIFEST_NAME = 'manifest.json';
/** The extensions a tile may have. */
export const TILE_EXTENSIONS = ['webp', 'jpg'] as const;

/** Byte caps of section 12 rule 5 (named constants, provisional). */
export const MAX_TILE_BYTES = 4 * 1024 * 1024;
export const MAX_THUMB_BYTES = 2 * 1024 * 1024;

/** The formats a tile set may be stored in (section 8.8). */
export const TILE_FORMATS = ['webp-lossless', 'jpeg-0.9'] as const;
/** The one tile size (section 8.8). */
export const TILE_SIZE = 512;
/** A tile manifest larger than this is not read or written: far above any real one. */
export const MAX_MANIFEST_BYTES = 1024 * 1024;
/** Longest renderer name and longest note in a tile manifest (characters). */
export const MAX_MANIFEST_TEXT_CHARS = 2000;
/** Most notes a tile manifest may carry: far above the five kinds a sheet can have (8.14). */
export const MAX_MANIFEST_NOTES = 100;

/** Longest project name and job number main accepts over IPC (characters). Far above anything typed by hand. */
export const MAX_PROJECT_NAME_CHARS = 200;
export const MAX_JOB_NUMBER_CHARS = 100;
/** Longest log message main accepts from the page; longer ones are cut. */
export const MAX_LOG_MESSAGE_CHARS = 8000;
/** Longest display name of a picked file (characters). */
export const MAX_PICKED_NAME_CHARS = 1024;

/** An object literal or JSON object: its prototype is Object.prototype or null. Not an array, not a class instance. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** True when `value` is a plain object whose own keys are exactly `keys`, no more and no fewer. */
function hasExactlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(value, k));
}

/** The SHAPE of a project handle. Whether main issued it is checked against main's table. */
export function checkProjectHandle(value: unknown): Checked<ProjectHandle> {
  if (typeof value !== 'string') return refuse('the project handle is not a string');
  if (!PROJECT_HANDLE_FORM.test(value)) return refuse('the project handle is not in the form main issues');
  return pass(value as ProjectHandle);
}

export function checkId(value: unknown, what: string): Checked<Id> {
  if (!isValidId(value)) return refuse(`${what} is not a well-formed id`);
  return pass(value);
}

/** `library.create`: `{ name, jobNumber }`, both strings, the name not blank. */
export function checkNewProjectRequest(value: unknown): Checked<NewProjectRequest> {
  if (!isPlainObject(value) || !hasExactlyKeys(value, ['name', 'jobNumber'])) {
    return refuse('the project details must be an object with exactly a name and a job number');
  }
  const { name, jobNumber } = value;
  if (typeof name !== 'string') return refuse('the project name is not a string');
  if (typeof jobNumber !== 'string') return refuse('the job number is not a string');
  if (name.trim() === '') return refuse('the project name is empty');
  if (name.length > MAX_PROJECT_NAME_CHARS) return refuse(`the project name is longer than ${String(MAX_PROJECT_NAME_CHARS)} characters`);
  if (jobNumber.length > MAX_JOB_NUMBER_CHARS) return refuse(`the job number is longer than ${String(MAX_JOB_NUMBER_CHARS)} characters`);
  return pass({ name, jobNumber });
}

/**
 * A stored source's file name: a bare `<id>.<ext>`, `<id>` in the core id form and `<ext>`
 * one of pdf, png, jpg, tif (rule 8). No folder, no drive, no stream, no trailing dot.
 */
export function checkSourceFileName(value: unknown): Checked<string> {
  if (typeof value !== 'string') return refuse('the file name is not a string');
  const dot = value.indexOf('.');
  if (dot === -1) return refuse('the file name has no extension');
  const id = value.slice(0, dot);
  const ext = value.slice(dot + 1);
  if (!isValidId(id)) return refuse('the file name does not start with a well-formed id');
  if (!(SOURCE_FILE_EXTENSIONS as readonly string[]).includes(ext)) return refuse('the file name does not end in pdf, png, jpg or tif');
  return pass(value);
}

export function checkTileSetKey(value: unknown): Checked<TileSetKey> {
  if (!isPlainObject(value) || !hasExactlyKeys(value, ['projectId', 'sheetId', 'recipeId'])) {
    return refuse('the tile set key must be an object with exactly projectId, sheetId and recipeId');
  }
  const { projectId, sheetId, recipeId } = value;
  if (!isValidId(projectId)) return refuse('the tile set key has a projectId that is not a well-formed id');
  if (!isValidId(sheetId)) return refuse('the tile set key has a sheetId that is not a well-formed id');
  if (typeof recipeId !== 'string' || !RECIPE_ID_FORM.test(recipeId)) return refuse('the tile set key has a recipeId that is not 16 hex digits');
  return pass({ projectId, sheetId, recipeId });
}

/**
 * A tile file name: `manifest.json`, or `<level>/<col>_<row>.webp|.jpg` where the part
 * before the extension is exactly what the core's `tileKey` writes (so `02/3_1.webp`,
 * with its leading zero, is refused).
 */
export function checkTileName(value: unknown): Checked<string> {
  if (typeof value !== 'string') return refuse('the tile name is not a string');
  if (value === TILE_MANIFEST_NAME) return pass(value);
  const dot = value.lastIndexOf('.');
  if (dot === -1) return refuse('the tile name has no extension');
  const stem = value.slice(0, dot);
  const ext = value.slice(dot + 1);
  if (!(TILE_EXTENSIONS as readonly string[]).includes(ext)) return refuse('the tile name does not end in webp or jpg');
  try {
    const { level, col, row } = parseTileKey(stem);
    if (tileKey(level, col, row) !== stem) return refuse('the tile name is not written the way the program writes it');
  } catch {
    return refuse('the tile name is not a tile key');
  }
  return pass(value);
}

export function checkTileKey(value: unknown): Checked<TileKey> {
  if (!isPlainObject(value) || !hasExactlyKeys(value, ['set', 'name'])) return refuse('the tile key must be an object with exactly set and name');
  const set = checkTileSetKey(value.set);
  if (!set.ok) return set;
  const name = checkTileName(value.name);
  if (!name.ok) return name;
  return pass({ set: set.value, name: name.value });
}

/** The SHAPE of a picked file. Whether main issued the token is checked against main's table. */
export function checkPickedFile(value: unknown): Checked<PickedFile> {
  if (!isPlainObject(value) || !hasExactlyKeys(value, ['token', 'name', 'byteLength'])) {
    return refuse('the picked file must be an object with exactly token, name and byteLength');
  }
  const { token, name, byteLength } = value;
  if (typeof token !== 'string' || !PICKED_FILE_TOKEN_FORM.test(token)) return refuse('the picked-file token is not in the form main issues');
  if (typeof name !== 'string' || name.length > MAX_PICKED_NAME_CHARS) return refuse('the picked file has no usable name');
  if (typeof byteLength !== 'number' || !Number.isSafeInteger(byteLength) || byteLength < 0) return refuse('the picked file has no usable size');
  return pass({ token, name, byteLength });
}

export function checkPickKind(value: unknown): Checked<'files' | 'folder'> {
  if (value !== 'files' && value !== 'folder') return refuse("the kind of pick is neither 'files' nor 'folder'");
  return pass(value);
}

/** Bytes for a tile or a thumbnail: a real ArrayBuffer, at most `maxBytes` long. */
export function checkBytes(value: unknown, maxBytes: number, what: string): Checked<ArrayBuffer> {
  if (Object.prototype.toString.call(value) !== '[object ArrayBuffer]') return refuse(`${what} is not an ArrayBuffer`);
  const bytes = value as ArrayBuffer;
  if (bytes.byteLength > maxBytes) return refuse(`${what} is larger than ${String(maxBytes)} bytes`);
  return pass(bytes);
}

export function checkLogLevel(value: unknown): Checked<LogLevel> {
  if (typeof value !== 'string' || !(LOG_LEVELS as readonly string[]).includes(value)) return refuse('the log level is not one of debug, info, warn, error');
  return pass(value as LogLevel);
}

/** A log message from the page: a string, cut to `MAX_LOG_MESSAGE_CHARS`. */
export function checkLogMessage(value: unknown): Checked<string> {
  if (typeof value !== 'string') return refuse('the log message is not a string');
  return pass(value.length > MAX_LOG_MESSAGE_CHARS ? `${value.slice(0, MAX_LOG_MESSAGE_CHARS)}… (cut)` : value);
}

/** Paths the preload made from dropped files (rule 3). Only the shape is checked here. */
export function checkDroppedPaths(value: unknown): Checked<string[]> {
  if (!Array.isArray(value) || !value.every((p): p is string => typeof p === 'string')) return refuse('the dropped files are not a list of strings');
  return pass([...value]);
}

/** The page's answer to a close request: the id main gave, and 'close' or 'stay'. */
export function checkCloseRequestId(value: unknown): Checked<number> {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) return refuse('the close request id is not a positive whole number');
  return pass(value);
}

export function checkCloseAnswer(value: unknown): Checked<CloseAnswer> {
  if (typeof value !== 'string' || !(CLOSE_ANSWERS as readonly string[]).includes(value)) return refuse("the answer is neither 'close' nor 'stay'");
  return pass(value as CloseAnswer);
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isCountList = (value: unknown): value is number[] => Array.isArray(value) && value.every(isCount);

/**
 * One note of a tile manifest. The type in src/shared/ipc.ts is a plain string until the
 * raster pipeline settles it (8.11); the notes of 8.14 (`SheetNote`) are small objects with
 * a `kind`, so both forms pass: a short text, or a plain object with a `kind` whose JSON
 * text is short. A note never becomes part of a path; the check only keeps it small and plain.
 */
function isManifestNote(note: unknown): boolean {
  if (typeof note === 'string') return note.length <= MAX_MANIFEST_TEXT_CHARS;
  if (!isPlainObject(note) || typeof note.kind !== 'string' || note.kind === '') return false;
  try {
    return JSON.stringify(note).length <= MAX_MANIFEST_TEXT_CHARS;
  } catch {
    return false;
  }
}

/**
 * A tile manifest (section 8.8), as main reads it from the cache and as the page hands it
 * over to be written. The fields 8.8 lists are checked one by one; a property this version
 * does not know is left alone, so that a later version's manifest is not thrown away for it.
 * A manifest that fails makes its whole tile set invalid.
 */
export function checkTileManifest(value: unknown): Checked<TileManifest> {
  if (!isPlainObject(value)) return refuse('the manifest is not an object');
  const { recipe, format, complete, blocksDone, provisionalLevels, notes, createdAt, lastUsedAt } = value;
  if (!isPlainObject(recipe)) return refuse('the manifest has no recipe');
  if (Object.hasOwn(recipe, 'format')) return refuse('the recipe that names the folder must not carry the format');
  if (!isCount(recipe.rasterVersion) || recipe.rasterVersion < 1) return refuse('the recipe has a rasterVersion that is not a positive whole number');
  if (typeof recipe.renderer !== 'string' || recipe.renderer === '' || recipe.renderer.length > MAX_MANIFEST_TEXT_CHARS) return refuse('the recipe has no usable renderer name');
  if (!isCount(recipe.chromium) || recipe.chromium < 1) return refuse('the recipe has a chromium version that is not a positive whole number');
  const source = recipe.source;
  if (!isPlainObject(source)) return refuse('the recipe has no source');
  if (!checkSourceFileName(source.file).ok) return refuse('the recipe names a source file that is not in the checked form');
  if (!isCount(source.byteLength)) return refuse('the recipe has a source size that is not a whole number');
  if (!isCount(source.pageIndex)) return refuse('the recipe has a page index that is not a whole number');
  if (!isCount(recipe.widthPx) || recipe.widthPx < 1 || !isCount(recipe.heightPx) || recipe.heightPx < 1) return refuse('the recipe has a size that is not two positive whole numbers');
  const { pxPerPoint } = recipe;
  if (pxPerPoint !== null && !(typeof pxPerPoint === 'number' && Number.isFinite(pxPerPoint) && pxPerPoint > 0)) return refuse('the recipe has a pxPerPoint that is neither null nor a number above 0');
  if (recipe.tileSize !== TILE_SIZE) return refuse(`the recipe has a tile size other than ${String(TILE_SIZE)}`);
  if (typeof format !== 'string' || !(TILE_FORMATS as readonly string[]).includes(format)) return refuse('the manifest has a format that is neither webp-lossless nor jpeg-0.9');
  if (typeof complete !== 'boolean') return refuse('the manifest does not say whether the set is complete');
  if (!isCountList(blocksDone)) return refuse('the manifest has a list of finished blocks that is not whole numbers');
  if (!isCountList(provisionalLevels)) return refuse('the manifest has a list of provisional levels that is not whole numbers');
  if (!Array.isArray(notes) || notes.length > MAX_MANIFEST_NOTES || !notes.every(isManifestNote)) return refuse('the manifest has notes that are not a short list of short texts or small objects with a kind');
  if (!isIsoTimestamp(createdAt) || !isIsoTimestamp(lastUsedAt)) return refuse('the manifest has a time that is not a UTC timestamp');
  return pass(value as unknown as TileManifest);
}

/** The bytes of a `manifest.json` as text and then as a checked manifest. */
export function checkTileManifestText(text: string): Checked<TileManifest> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return refuse('the manifest is not JSON');
  }
  return checkTileManifest(parsed);
}
