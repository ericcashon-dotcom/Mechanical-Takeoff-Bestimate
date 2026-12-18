/**
 * A very small static file server for the browser project: it serves the built page
 * (dist/renderer) on a free port of the loopback interface, with the same
 * Content-Security-Policy header the Electron program sends, so the browser run is held to
 * the same policy. Nothing else is served and nothing is written.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { buildCsp } from '../../../src/shared/csp';

const TYPES: Record<string, string> = {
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
};

export interface StaticServer {
  /** The URL of the folder, ending in a slash. */
  readonly url: string;
  /** Every request path the server answered with something other than 200. */
  readonly misses: string[];
  close(): Promise<void>;
}

export async function startStaticServer(rootDir: string): Promise<StaticServer> {
  const root = path.resolve(rootDir);
  const misses: string[] = [];
  const csp = buildCsp({ forHeader: true });
  const server = http.createServer((request, response) => {
    const send = (status: number, body: string): void => {
      misses.push(`${String(status)} ${request.url ?? ''}`);
      response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'content-security-policy': csp });
      response.end(body);
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      send(405, 'method not allowed');
      return;
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    } catch {
      send(400, 'bad request');
      return;
    }
    if (pathname.endsWith('/')) pathname += 'index.html';
    const file = path.resolve(root, `.${pathname}`);
    if (file !== root && !file.startsWith(root + path.sep)) {
      send(403, 'outside the served folder');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        send(404, 'not found');
        return;
      }
      response.writeHead(200, {
        'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'content-security-policy': csp,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      });
      response.end(request.method === 'HEAD' ? undefined : data);
    });
  });
  // Port 0: the system picks a free port, so two runs never collide.
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}/`,
    misses,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
