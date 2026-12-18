/**
 * Serves the bundled page on app://renderer/ (docs/ARCHITECTURE.md section 15). Never
 * file://. Every response, documents and scripts alike, carries the Content-Security-Policy
 * as a real header: a worker takes its policy from its own response, not from the page.
 *
 * Promoted from the toolchain spike. This module does not import Electron.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildCsp } from '../shared/csp';
import { APP_HOST } from '../shared/identity';
import { resolveInsideRoot } from './pathGuard';

const APP_MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export const CSP_HEADER = buildCsp({ forHeader: true });

/** The handler for app:// requests: the files of `rendererDir` (inside app.asar when packaged). */
export function createAppProtocolHandler(rendererDir: string): (request: Request) => Promise<Response> {
  const securityHeaders = {
    'Content-Security-Policy': CSP_HEADER,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  const notFound = (): Response => new Response('not found', { status: 404, headers: { ...securityHeaders, 'Content-Type': 'text/plain; charset=utf-8' } });

  return async (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return notFound();
    }
    if (url.host !== APP_HOST || (request.method !== 'GET' && request.method !== 'HEAD')) return notFound();
    const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
    const guard = resolveInsideRoot(rendererDir, pathname);
    if (!guard.ok) return notFound();
    try {
      // fs in the main process reads transparently from app.asar.
      const body = await fs.readFile(guard.path);
      const type = APP_MIME[path.extname(guard.path).toLowerCase()] ?? 'application/octet-stream';
      return new Response(request.method === 'HEAD' ? null : body, {
        status: 200,
        headers: { ...securityHeaders, 'Content-Type': type, 'Content-Length': String(body.byteLength) },
      });
    } catch {
      return notFound();
    }
  };
}
