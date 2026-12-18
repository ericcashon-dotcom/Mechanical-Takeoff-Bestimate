/**
 * Serves local files to the page on the privileged scheme ptk:// (docs/ARCHITECTURE.md
 * section 15): drawing sources and thumbnails of a project, read-only.
 *
 *   ptk://project/<project handle>/sources/<sourceId>.<ext>
 *   ptk://project/<project handle>/thumbs/<sheetId>.png
 *
 *  - GET and HEAD only;
 *  - the project is named by a handle from main's table, never by a path (section 12);
 *  - the file name must be in the checked form of section 12 rule 8;
 *  - the path guard, and the real path of the file must lie inside the real path of the
 *    project folder, which must lie inside the library root;
 *  - a single byte range is supported: 206 with Content-Range, 416 when it cannot be met;
 *  - the body is streamed from disk, never read whole.
 *
 * `serveFileBelow` is the streaming handler of the toolchain spike (its 'stream' mode;
 * ranges of a 300 MB file were exact there, docs/spikes/electron-toolchain.md section 5).
 * This module does not import Electron.
 */
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import nodePath from 'node:path';
import { Readable } from 'node:stream';
import { isValidId } from '../core/index';
import { APP_ORIGIN, LOCAL_PROJECT_HOST, SOURCES_DIR_NAME, THUMBS_DIR_NAME } from '../shared/identity';
import { checkSourceFileName } from '../shared/validate';
import type { HandleTable } from './handles';
import type { Logger } from './log';
import { isInside, parseRange, resolveSegmentsInsideRoot } from './pathGuard';
import type { RealPathGuard } from './pathGuard';

const MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.tif': 'image/tiff',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
};

function baseHeaders(): Headers {
  return new Headers({
    // The page (app://renderer) is another origin than ptk://, so fetch() needs CORS headers.
    // Only the program's own page is named.
    'Access-Control-Allow-Origin': APP_ORIGIN,
    'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Range, Content-Length',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
}

function refuse(status: number, message: string): Response {
  const headers = baseHeaders();
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  return new Response(message, { status, headers });
}

/**
 * Serves the file `segments` below `root`. The segments must already be decoded; they are
 * run through the path guard here, and the file's real path is compared with the root's.
 */
export async function serveFileBelow(request: Request, root: string, segments: readonly string[]): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(405, 'method not allowed');
  const guard = resolveSegmentsInsideRoot(root, segments);
  if (!guard.ok) return refuse(403, `refused: ${guard.reason}`);

  let filePath: string;
  let size: number;
  try {
    // realpath defeats a link inside the root that points outside it.
    const [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(guard.path)]);
    if (!isInside(realRoot, realFile)) return refuse(403, 'refused: resolves outside root');
    const stat = await fs.stat(realFile);
    if (!stat.isFile()) return refuse(404, 'not a file');
    filePath = realFile;
    size = stat.size;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return refuse(code === 'ENOENT' || code === 'ENOTDIR' ? 404 : 500, `cannot open: ${code ?? 'error'}`);
  }

  const range = parseRange(request.headers.get('range'), size);
  const headers = baseHeaders();
  headers.set('Content-Type', MIME[nodePath.extname(filePath).toLowerCase()] ?? 'application/octet-stream');

  if (range.kind === 'unsatisfiable') {
    headers.set('Content-Range', `bytes */${String(size)}`);
    return new Response(null, { status: 416, headers });
  }

  const start = range.kind === 'partial' ? range.start : 0;
  const end = range.kind === 'partial' ? range.end : size - 1;
  const length = size === 0 ? 0 : end - start + 1;
  headers.set('Content-Length', String(length));
  if (range.kind === 'partial') headers.set('Content-Range', `bytes ${String(start)}-${String(end)}/${String(size)}`);
  const status = range.kind === 'partial' ? 206 : 200;
  if (request.method === 'HEAD' || length === 0) return new Response(null, { status, headers });

  const nodeStream = createReadStream(filePath, { start, end, highWaterMark: 256 * 1024 });
  // Readable.toWeb destroys the Node stream when the consumer cancels (request aborted).
  const body = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
  return new Response(body, { status, headers });
}

export interface LocalFileDeps {
  readonly libraryDir: string;
  readonly handles: HandleTable;
  readonly guard: RealPathGuard;
  readonly log: Logger;
}

/** The handler for ptk:// requests. A refusal is logged without the URL's path. */
export function createLocalFileHandler(deps: LocalFileDeps): (request: Request) => Promise<Response> {
  const refuseAndLog = (status: number, why: string): Response => {
    deps.log.warn(`ptk:// request refused (${String(status)}): ${why}`);
    return refuse(status, `refused: ${why}`);
  };

  return async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return refuseAndLog(405, 'method not allowed');
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return refuseAndLog(400, 'unreadable URL');
    }
    if (url.host !== LOCAL_PROJECT_HOST) return refuseAndLog(404, 'unknown host');
    if (url.search !== '' || url.hash !== '') return refuseAndLog(400, 'query or fragment');

    const parts: string[] = [];
    for (const raw of url.pathname.split('/').slice(1)) {
      try {
        parts.push(decodeURIComponent(raw));
      } catch {
        return refuseAndLog(403, 'malformed percent-encoding');
      }
    }
    // Exactly: <handle>/<area>/<file>
    if (parts.length !== 3) return refuseAndLog(403, 'not a project file address');
    const [handle, area, file] = parts as [string, string, string];

    const entry = deps.handles.resolve(handle);
    if (entry === null) return refuseAndLog(403, 'unknown project handle');

    if (area === SOURCES_DIR_NAME) {
      if (!checkSourceFileName(file).ok) return refuseAndLog(403, 'not a source file name');
    } else if (area === THUMBS_DIR_NAME) {
      if (!file.endsWith('.png') || !isValidId(file.slice(0, -4))) return refuseAndLog(403, 'not a thumbnail name');
    } else {
      return refuseAndLog(403, 'not a served folder');
    }

    const checked = await deps.guard.checkFolder(deps.libraryDir, entry.folderPath);
    if (!checked.ok) return refuseAndLog(403, `path guard (${checked.reason})`);
    return serveFileBelow(request, entry.folderPath, [area, file]);
  };
}
