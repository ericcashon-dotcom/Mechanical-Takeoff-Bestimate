/**
 * What the specs of main's file stores share: a library on a real scratch folder with the
 * handle table, path guard and queue that the stores are given as well, and a log that
 * keeps its lines. Scratch folders go under the checkout's temporary folder.
 */
import nodeFs from 'node:fs/promises';
import path from 'node:path';
import { tmpDir } from '../../../scripts/paths.mjs';
import { createHandleTable } from '../../../src/main/handles';
import type { HandleTable } from '../../../src/main/handles';
import { createLibrary } from '../../../src/main/library';
import type { Library } from '../../../src/main/library';
import type { Logger } from '../../../src/main/log';
import { createRealPathGuard } from '../../../src/main/pathGuard';
import type { RealPathGuard } from '../../../src/main/pathGuard';
import { createKeyedQueue } from '../../../src/main/saveQueue';
import type { KeyedQueue } from '../../../src/main/saveQueue';
import type { ProjectHandle } from '../../../src/shared/ipc';

export function memoryLog(lines: string[]): Logger {
  return {
    log: (level, source, message) => void lines.push(`${level} ${source} ${message}`),
    debug: (m) => void lines.push(`debug ${m}`),
    info: (m) => void lines.push(`info ${m}`),
    warn: (m) => void lines.push(`warn ${m}`),
    error: (m) => void lines.push(`error ${m}`),
    file: '',
  };
}

export interface LibraryRig {
  /** The scratch folder of this rig: holds `Projects`, and whatever else a test puts beside it. */
  readonly base: string;
  /** The library root. */
  readonly root: string;
  readonly library: Library;
  readonly handles: HandleTable;
  readonly guard: RealPathGuard;
  readonly queue: KeyedQueue;
  readonly log: Logger;
  readonly lines: string[];
  /** Makes a project and returns its handle and folder. The project is open (it may be written to). */
  project(name: string): Promise<{ handle: ProjectHandle; folder: string }>;
}

let counter = 0;

export async function libraryRig(scratch: string): Promise<LibraryRig> {
  const base = path.join(scratch, `rig-${String(++counter)}`);
  const root = path.join(base, 'Projects');
  await nodeFs.mkdir(base, { recursive: true });
  const lines: string[] = [];
  const log = memoryLog(lines);
  const handles = createHandleTable();
  const guard = createRealPathGuard();
  const queue = createKeyedQueue();
  let tick = 0;
  const library = createLibrary({ libraryDir: root, appVersion: '0.1.0', log, guard, handles, queue, now: () => new Date(Date.UTC(2026, 11, 18, 10, 0, tick++)) });
  return {
    base,
    root,
    library,
    handles,
    guard,
    queue,
    log,
    lines,
    async project(name) {
      const handle = await library.create({ name, jobNumber: '' });
      const entry = handles.resolve(handle);
      if (entry === null) throw new Error('the library did not issue a handle');
      return { handle, folder: entry.folderPath };
    },
  };
}

export function scratchFolder(name: string): string {
  return path.join(tmpDir, `unit-${name}-${String(process.pid)}`);
}

/** Every file below `dir` with its bytes and modification time: what "nothing was written" is checked against. */
export async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const dirent of await nodeFs.readdir(dir, { withFileTypes: true, recursive: true })) {
    const full = path.join(dirent.parentPath, dirent.name);
    const rel = path.relative(dir, full).split(path.sep).join('/');
    if (dirent.isSymbolicLink()) out[rel] = 'link';
    else if (dirent.isDirectory()) out[`${rel}/`] = 'folder';
    else {
      const stat = await nodeFs.stat(full);
      out[rel] = `${String(stat.mtimeMs)} ${String(stat.size)} ${(await nodeFs.readFile(full)).subarray(0, 4096).toString('base64')}`;
    }
  }
  return out;
}

/** The error a promise rejects with; a failed test when it resolves. */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('the call did not reject');
}

export const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';

/** A deterministic PDF-looking file of `size` bytes: `%PDF-1.7\n`, then byte i = (i * 31 + 7) mod 256. */
export function pdfBytes(size: number): Buffer {
  const header = Buffer.from('%PDF-1.7\n', 'latin1');
  const out = Buffer.alloc(Math.max(size, header.length));
  for (let i = 0; i < out.length; i++) out[i] = (i * 31 + 7) % 256;
  header.copy(out, 0);
  return out;
}

export const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
export const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0]);
export const TIFF_LE_BYTES = Buffer.from([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0]);
export const TIFF_BE_BYTES = Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8]);
