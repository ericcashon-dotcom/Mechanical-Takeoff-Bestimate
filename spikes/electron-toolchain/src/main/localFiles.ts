import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import nodePath from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { net } from 'electron';
import { parseRange, resolveInsideRoot } from './pathGuard';

const MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
};

/** How the body of a response is produced; the spike measures all three. */
export type ServeMode = 'stream' | 'buffer' | 'netfetch';

/** Files up to this size are read in one go in 'buffer' mode; larger ones are always streamed. */
const BUFFER_MODE_LIMIT = 4 * 1024 * 1024;

export const localFileStats = { requests: 0, preflights: 0, refused: 0, partial: 0, bytesServed: 0 };

function baseHeaders(): Headers {
  return new Headers({
    // The page (app://renderer or file://) is a different origin from the file scheme, so
    // fetch() needs CORS headers. '*' is safe here: nothing but our own bundled page can run.
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Range, Content-Length',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
}

function refuse(status: number, message: string): Response {
  localFileStats.refused++;
  const headers = baseHeaders();
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  return new Response(message, { status, headers });
}

/**
 * Serves one file below `root` for a request on a privileged custom scheme.
 *
 * - GET and HEAD only (plus the CORS preflight);
 * - strict path validation (pathGuard.ts) and a realpath check against symlink escapes;
 * - single-range support: 206 + Content-Range, 416 when unsatisfiable;
 * - the body is streamed from disk, never read whole (except small files in 'buffer' mode).
 */
export async function serveLocalFile(request: Request, root: string, mode: ServeMode): Promise<Response> {
  localFileStats.requests++;
  if (request.method === 'OPTIONS') {
    localFileStats.preflights++;
    const headers = baseHeaders();
    headers.set('Access-Control-Allow-Methods', 'GET, HEAD');
    headers.set('Access-Control-Allow-Headers', 'Range');
    headers.set('Access-Control-Max-Age', '86400');
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(405, 'method not allowed');

  const url = new URL(request.url);
  const guard = resolveInsideRoot(root, url.pathname);
  if (!guard.ok) return refuse(403, `refused: ${guard.reason}`);

  let filePath: string;
  let size: number;
  try {
    // realpath defeats a symlink inside the root that points outside it.
    const [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(guard.path)]);
    const prefix = realRoot.endsWith(nodePath.sep) ? realRoot : realRoot + nodePath.sep;
    if (!realFile.startsWith(prefix)) return refuse(403, 'refused: resolves outside root');
    const stat = await fs.stat(realFile);
    if (!stat.isFile()) return refuse(404, 'not a file');
    filePath = realFile;
    size = stat.size;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return refuse(code === 'ENOENT' || code === 'ENOTDIR' ? 404 : 500, `cannot open: ${code ?? 'error'}`);
  }

  const rangeHeader = request.headers.get('range');

  if (mode === 'netfetch') {
    // Let Chromium's own file loader do the work. Kept for comparison: see the report for
    // what it does with Range.
    const upstream = await net.fetch(pathToFileURL(filePath).toString(), {
      method: request.method,
      headers: rangeHeader ? { Range: rangeHeader } : {},
      bypassCustomProtocolHandlers: true,
    });
    const headers = new Headers(upstream.headers);
    for (const [k, v] of baseHeaders()) if (!headers.has(k)) headers.set(k, v);
    if (upstream.status === 206) localFileStats.partial++;
    return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers });
  }

  const range = parseRange(rangeHeader, size);
  const headers = baseHeaders();
  headers.set('Content-Type', MIME[nodePath.extname(filePath).toLowerCase()] ?? 'application/octet-stream');

  if (range.kind === 'unsatisfiable') {
    headers.set('Content-Range', `bytes */${size}`);
    localFileStats.refused++;
    return new Response(null, { status: 416, headers });
  }

  const start = range.kind === 'partial' ? range.start : 0;
  const end = range.kind === 'partial' ? range.end : size - 1;
  const length = size === 0 ? 0 : end - start + 1;
  headers.set('Content-Length', String(length));
  if (range.kind === 'partial') {
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    localFileStats.partial++;
  }
  const status = range.kind === 'partial' ? 206 : 200;
  if (request.method === 'HEAD' || length === 0) return new Response(null, { status, headers });

  localFileStats.bytesServed += length;
  if (mode === 'buffer' && length <= BUFFER_MODE_LIMIT) {
    if (range.kind === 'full') return new Response(await fs.readFile(filePath), { status, headers });
    const handle = await fs.open(filePath, 'r');
    try {
      const buf = Buffer.allocUnsafe(length);
      await handle.read(buf, 0, length, start);
      return new Response(buf, { status, headers });
    } finally {
      await handle.close();
    }
  }

  const nodeStream = createReadStream(filePath, { start, end, highWaterMark: 256 * 1024 });
  // Readable.toWeb destroys the Node stream when the consumer cancels (request aborted).
  const body = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
  return new Response(body, { status, headers });
}
