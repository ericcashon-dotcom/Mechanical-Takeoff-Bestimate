import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRange, resolveInsideRoot, resolveRelPathInsideRoot } from '../../src/main/pathGuard';

const ROOT = '/srv/project';
const WIN_ROOT = 'C:\\Users\\estimator\\Documents\\Pipe Takeoff\\Projects\\Job 1';

/** What the URL parser hands to protocol.handle for a given URL string. */
const pathnameOf = (url: string): string => new URL(url).pathname;

describe('resolveInsideRoot (URL pathname -> file below root)', () => {
  it('accepts ordinary files, including spaces and non-ASCII names', () => {
    expect(resolveInsideRoot(ROOT, '/tiles/3/0_0.png')).toEqual({ ok: true, path: '/srv/project/tiles/3/0_0.png', segments: ['tiles', '3', '0_0.png'] });
    expect(resolveInsideRoot(ROOT, pathnameOf('ptfile://stream/sources/Level 2 – plan (rev B).pdf'))).toMatchObject({
      ok: true,
      path: '/srv/project/sources/Level 2 – plan (rev B).pdf',
    });
  });

  it.each([
    ['plain ../ (already collapsed by the URL parser, stays inside)', 'ptfile://stream/a/../../etc/passwd', true],
    ['%2e%2e segments (the URL parser collapses these too)', 'ptfile://stream/a/%2e%2e/%2e%2e/etc/passwd', true],
    ['encoded slash hiding a traversal', 'ptfile://stream/..%2f..%2fetc%2fpasswd', false],
    ['encoded backslash hiding a traversal', 'ptfile://stream/..%5c..%5cWindows%5cwin.ini', false],
    ['double-encoded traversal stays a literal name', 'ptfile://stream/%252e%252e%252fetc%252fpasswd', true],
    ['NUL byte', 'ptfile://stream/a.png%00.txt', false],
    ['drive letter', 'ptfile://stream/C:/Windows/win.ini', false],
    ['encoded drive letter', 'ptfile://stream/C%3A%5CWindows%5Cwin.ini', false],
    ['alternate data stream', 'ptfile://stream/sheet.pdf::$DATA', false],
    ['trailing dot', 'ptfile://stream/secret.txt.', false],
    ['trailing space', 'ptfile://stream/secret.txt%20', false],
    ['device name', 'ptfile://stream/NUL', false],
    ['device name with extension', 'ptfile://stream/tiles/con.png', false],
    ['empty segment', 'ptfile://stream/tiles//x.png', false],
    ['directory itself', 'ptfile://stream/', false],
    ['malformed escape', 'ptfile://stream/%E0%A4%A', false],
  ])('%s', (_name, url, allowed) => {
    const result = resolveInsideRoot(ROOT, pathnameOf(url));
    expect(result.ok).toBe(allowed);
    if (result.ok) expect(result.path.startsWith(`${ROOT}/`)).toBe(true);
  });

  it('never returns a path outside the root, whatever the input (fuzz, POSIX and Windows rules)', () => {
    const pieces = ['..', '.', '%2e%2e', '%2E%2E', '%2f', '%5c', '%5C', '\\', '/', 'a', 'b.png', 'C:', '%00', ' ', '%20', '.', '%252e', 'NUL', '..%2f', '%2e%2e%5c', '....', '%c0%af'];
    let seed = 12345;
    const rnd = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 4294967296;
    };
    let accepted = 0;
    for (let i = 0; i < 20000; i++) {
      const n = 1 + Math.floor(rnd() * 7);
      let pathname = '/';
      for (let k = 0; k < n; k++) pathname += pieces[Math.floor(rnd() * pieces.length)];
      for (const [root, impl] of [
        [ROOT, path.posix],
        [WIN_ROOT, path.win32],
      ] as const) {
        const result = resolveInsideRoot(root, pathname, impl);
        if (!result.ok) continue;
        accepted++;
        expect(result.path.startsWith(root + impl.sep), `${pathname} -> ${result.path}`).toBe(true);
        // A file may legitimately be NAMED "....x"; what must never happen is a ".." path step.
        const rel = impl.relative(root, result.path);
        expect(rel === '..' || rel.startsWith(`..${impl.sep}`) || impl.isAbsolute(rel), `${pathname} -> ${rel}`).toBe(false);
        for (const seg of result.segments) expect(seg === '..' || seg.includes('/') || seg.includes('\\'), pathname).toBe(false);
      }
    }
    expect(accepted).toBeGreaterThan(100); // the fuzz must exercise the accepting path too
  });

  it('applies the Windows rules with Windows paths', () => {
    expect(resolveInsideRoot(WIN_ROOT, '/tiles/0/1_2.png', path.win32)).toMatchObject({ ok: true, path: `${WIN_ROOT}\\tiles\\0\\1_2.png` });
    expect(resolveInsideRoot(WIN_ROOT, '/..%5C..%5C..%5CNTUSER.DAT', path.win32).ok).toBe(false);
    expect(resolveInsideRoot(WIN_ROOT, '/%5C%5Cserver%5Cshare%5Cx', path.win32).ok).toBe(false);
  });
});

describe('resolveRelPathInsideRoot (relative path from IPC)', () => {
  it('accepts a/b/c and refuses anything else', () => {
    expect(resolveRelPathInsideRoot(ROOT, 'tiles/0/1.png')).toMatchObject({ ok: true, path: '/srv/project/tiles/0/1.png' });
    for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'a\\..\\x', 'C:\\x', '', 'a//b', 'a/./b', 'x\u0000y']) {
      expect(resolveRelPathInsideRoot(ROOT, bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(resolveRelPathInsideRoot(ROOT, 42 as unknown as string).ok).toBe(false);
  });
});

describe('parseRange', () => {
  const size = 1000;
  it.each([
    [null, { kind: 'full' }],
    ['bytes=0-99', { kind: 'partial', start: 0, end: 99 }],
    ['bytes=900-', { kind: 'partial', start: 900, end: 999 }],
    ['bytes=-100', { kind: 'partial', start: 900, end: 999 }],
    ['bytes=-5000', { kind: 'partial', start: 0, end: 999 }],
    ['bytes=990-2000', { kind: 'partial', start: 990, end: 999 }],
    ['bytes=999-999', { kind: 'partial', start: 999, end: 999 }],
    ['bytes=1000-', { kind: 'unsatisfiable' }],
    ['bytes=1000-1001', { kind: 'unsatisfiable' }],
    ['bytes=-0', { kind: 'unsatisfiable' }],
    ['bytes=5-2', { kind: 'full' }],
    ['bytes=0-1,5-6', { kind: 'full' }],
    ['items=0-1', { kind: 'full' }],
    ['bytes=abc', { kind: 'full' }],
    ['bytes=-', { kind: 'full' }],
  ] as const)('%s', (header, expected) => {
    expect(parseRange(header, size)).toEqual(expected);
  });
  it('handles offsets beyond 2^32 (files larger than 4 GB)', () => {
    expect(parseRange('bytes=5000000000-5000000009', 6_000_000_000)).toEqual({ kind: 'partial', start: 5_000_000_000, end: 5_000_000_009 });
  });
});
