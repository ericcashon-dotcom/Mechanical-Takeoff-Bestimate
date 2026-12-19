import nodeFs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tmpDir } from '../../../scripts/paths.mjs';
import { CSP_HEADER, createAppProtocolHandler } from '../../../src/main/appProtocol';
import { createHandleTable } from '../../../src/main/handles';
import { createLocalFileHandler } from '../../../src/main/localFiles';
import type { Logger } from '../../../src/main/log';
import { createRealPathGuard } from '../../../src/main/pathGuard';
import { buildCsp } from '../../../src/shared/csp';

/**
 * The two protocol handlers, called directly with Request objects (no Electron):
 * app:// serves the page with the security headers, ptk:// serves a project's sources and
 * thumbnails by handle and nothing else (docs/ARCHITECTURE.md sections 12 and 15).
 */
const TMP = path.join(tmpDir, `unit-protocols-${String(process.pid)}`);
const rendererDir = path.join(TMP, 'renderer');
const libraryDir = path.join(TMP, 'Projects');
const projectDir = path.join(libraryDir, 'Job');
const ID = 'abcdefghjkmn';
/** Well formed, and not ID in any letter case. */
const ABSENT_ID = 'zyxwvu234567';
const PDF = Buffer.from('%PDF-1.7 0123456789 the rest of a source file');

beforeAll(async () => {
  await nodeFs.mkdir(path.join(rendererDir, 'assets'), { recursive: true });
  await nodeFs.writeFile(path.join(rendererDir, 'index.html'), '<!doctype html><title>x</title>');
  await nodeFs.writeFile(path.join(rendererDir, 'assets', 'app.js'), 'export {};');
  await nodeFs.writeFile(path.join(TMP, 'secret.txt'), 'outside the page folder');
  await nodeFs.mkdir(path.join(projectDir, 'sources'), { recursive: true });
  await nodeFs.mkdir(path.join(projectDir, 'thumbs'), { recursive: true });
  await nodeFs.writeFile(path.join(projectDir, 'project.json'), '{"marker":"PROJECT-JSON-CONTENT"}');
  await nodeFs.writeFile(path.join(projectDir, 'sources', `${ID}.pdf`), PDF);
  await nodeFs.writeFile(path.join(projectDir, 'thumbs', `${ID}.png`), 'PNG');
});
afterAll(() => nodeFs.rm(TMP, { recursive: true, force: true }));

describe('app://', () => {
  const handler = (): ReturnType<typeof createAppProtocolHandler> => createAppProtocolHandler(rendererDir);

  it('serves the page and its files with the policy header on every response', async () => {
    expect(CSP_HEADER).toBe(buildCsp({ forHeader: true }));
    for (const [url, type] of [
      ['app://renderer/index.html', 'text/html; charset=utf-8'],
      ['app://renderer/', 'text/html; charset=utf-8'],
      ['app://renderer/assets/app.js', 'text/javascript; charset=utf-8'],
    ] as const) {
      const response = await handler()(new Request(url));
      expect(response.status, url).toBe(200);
      expect(response.headers.get('Content-Type')).toBe(type);
      expect(response.headers.get('Content-Security-Policy')).toBe(CSP_HEADER);
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    }
    const head = await handler()(new Request('app://renderer/index.html', { method: 'HEAD' }));
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it.each([
    'app://renderer/missing.js',
    'app://renderer/..%2Fsecret.txt',
    'app://renderer/%2e%2e/secret.txt',
    'app://renderer/assets/..%5C..%5Csecret.txt',
    'app://renderer/assets%2Fapp.js',
    'app://renderer/assets/app.js:stream',
    'app://renderer/CON',
    'app://other/index.html',
  ])('answers 404 with the policy header for %s', async (url) => {
    const response = await handler()(new Request(url));
    expect(response.status).toBe(404);
    expect(response.headers.get('Content-Security-Policy')).toBe(CSP_HEADER);
    expect(await response.text()).toBe('not found');
  });

  it('refuses anything but GET and HEAD', async () => {
    const response = await handler()(new Request('app://renderer/index.html', { method: 'POST', body: 'x' }));
    expect(response.status).toBe(404);
  });
});

describe('ptk://', () => {
  function rig(): { handler: (request: Request) => Promise<Response>; handle: string; lines: string[] } {
    const lines: string[] = [];
    const log: Logger = { log: () => undefined, debug: () => undefined, info: () => undefined, warn: (m) => void lines.push(m), error: () => undefined, file: '' };
    const handles = createHandleTable();
    const { handle } = handles.issue('Job', projectDir);
    return { handler: createLocalFileHandler({ libraryDir, handles, guard: createRealPathGuard(), log }), handle, lines };
  }

  it('serves a source whole, and in ranges, to the program’s own page only', async () => {
    const { handler, handle } = rig();
    const url = `ptk://project/${handle}/sources/${ID}.pdf`;
    const whole = await handler(new Request(url));
    expect(whole.status).toBe(200);
    expect(whole.headers.get('Content-Type')).toBe('application/pdf');
    expect(whole.headers.get('Content-Length')).toBe(String(PDF.byteLength));
    expect(whole.headers.get('Accept-Ranges')).toBe('bytes');
    expect(whole.headers.get('Access-Control-Allow-Origin')).toBe('app://renderer');
    expect(whole.headers.get('Cache-Control')).toBe('no-store');
    expect(Buffer.from(await whole.arrayBuffer()).equals(PDF)).toBe(true);

    const part = await handler(new Request(url, { headers: { Range: 'bytes=9-18' } }));
    expect(part.status).toBe(206);
    expect(part.headers.get('Content-Range')).toBe(`bytes 9-18/${String(PDF.byteLength)}`);
    expect(await part.text()).toBe('0123456789');

    const tail = await handler(new Request(url, { headers: { Range: 'bytes=-4' } }));
    expect(tail.status).toBe(206);
    expect(await tail.text()).toBe('file');

    const beyond = await handler(new Request(url, { headers: { Range: 'bytes=5000-' } }));
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get('Content-Range')).toBe(`bytes */${String(PDF.byteLength)}`);

    const head = await handler(new Request(url, { method: 'HEAD' }));
    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Length')).toBe(String(PDF.byteLength));
    expect(await head.text()).toBe('');

    const thumb = await handler(new Request(`ptk://project/${handle}/thumbs/${ID}.png`));
    expect(thumb.status).toBe(200);
    expect(thumb.headers.get('Content-Type')).toBe('image/png');
  });

  it('answers 404 for a well-formed address whose file is not there', async () => {
    const { handler, handle } = rig();
    // An id that differs from the stored one by more than letter case: Windows file names
    // ignore case, so an upper-case copy of ID names the same file there and answers 200.
    expect((await handler(new Request(`ptk://project/${handle}/sources/${ABSENT_ID}.pdf`))).status).toBe(404);
    expect((await handler(new Request(`ptk://project/${handle}/thumbs/${ABSENT_ID}.png`))).status).toBe(404);
  });

  it('refuses everything that is not exactly a source or thumbnail of a project it knows', async () => {
    const { handler, handle, lines } = rig();
    const forged = `ph_${'0'.repeat(32)}`;
    const refused: [string, number][] = [
      [`ptk://project/${forged}/sources/${ID}.pdf`, 403],
      [`ptk://project/Job/sources/${ID}.pdf`, 403],
      [`ptk://project/${handle}/project.json`, 403],
      [`ptk://project/${handle}/sources/..%2Fproject.json`, 403],
      [`ptk://project/${handle}/sources/%2e%2e/project.json`, 403],
      [`ptk://project/${handle}/..%2F..%2Fsecret.txt/sources/${ID}.pdf`, 403],
      [`ptk://project/${handle}/sources/${ID}.pdf/x`, 403],
      [`ptk://project/${handle}/sources/${ID}.exe`, 403],
      [`ptk://project/${handle}/sources/${ID}.pdf%00.png`, 403],
      [`ptk://project/${handle}/sources/%E0%A4%A.pdf`, 403],
      [`ptk://project/${handle}/thumbs/${ID}.pdf`, 403],
      [`ptk://project/${handle}/thumbs/..%2F..%2Fx.png`, 403],
      [`ptk://project/${handle}/tiles/0_0.webp`, 403],
      [`ptk://project/${handle}/sources/${ID}.pdf?x=1`, 400],
      [`ptk://other/${handle}/sources/${ID}.pdf`, 404],
      [`ptk://project/${handle}`, 403],
    ];
    for (const [url, status] of refused) {
      const response = await handler(new Request(url));
      expect(response.status, url).toBe(status);
      const text = await response.text();
      expect(text, url).not.toContain('PROJECT-JSON-CONTENT');
      expect(text, url).not.toContain('outside the page folder');
    }
    const post = await handler(new Request(`ptk://project/${handle}/sources/${ID}.pdf`, { method: 'POST', body: 'x' }));
    expect(post.status).toBe(405);
    // Each refusal is logged, and no log line carries the address or a path.
    expect(lines).toHaveLength(refused.length + 1);
    for (const line of lines) {
      expect(line).toMatch(/^ptk:\/\/ request refused \(\d{3}\): /);
      expect(line).not.toContain(handle);
      expect(line).not.toContain('secret');
      expect(line).not.toContain(TMP);
    }
  });

  it('refuses a source that is a link to a file outside the project', async () => {
    if (process.platform === 'win32') return; // file links need a privilege on Windows; the folder case is in pathGuard.spec.ts
    const { handler, handle } = rig();
    const link = path.join(projectDir, 'sources', 'LINKLINKLINK.pdf');
    await nodeFs.symlink(path.join(TMP, 'secret.txt'), link);
    const response = await handler(new Request(`ptk://project/${handle}/sources/LINKLINKLINK.pdf`));
    await nodeFs.rm(link);
    expect(response.status).toBe(403);
    expect(await response.text()).toBe('refused: resolves outside root');
  });
});
