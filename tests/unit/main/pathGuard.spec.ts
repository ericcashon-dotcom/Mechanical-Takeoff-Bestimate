import fc from 'fast-check';
import nodeFs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tmpDir } from '../../../scripts/paths.mjs';
import { isWindowsDeviceName, projectFolderName } from '../../../src/core/index';
import { createRealPathGuard, isInside, parseRange, resolveInsideRoot, resolveRelPathInsideRoot, resolveSegmentsInsideRoot, segmentProblem } from '../../../src/main/pathGuard';

/**
 * The path guard, carried over from the toolchain spike.
 *
 * Expected paths are BUILT for the platform the test runs on. The spike wrote them as POSIX
 * literals ('/srv/project/tiles/...'), which is what failed on the first Windows run: there
 * `path.resolve('/srv/project')` is 'D:\srv\project'. The rules themselves are the same on
 * every platform; both `path.posix` and `path.win32` are also exercised explicitly, so the
 * Windows rules are tested on Linux and the other way round.
 */
const ROOT = path.resolve('/srv/project');
const below = (...segments: string[]): string => path.join(ROOT, ...segments);
const POSIX_ROOT = '/srv/project';
const WIN_ROOT = 'C:\\Users\\estimator\\Documents\\Pipe Takeoff\\Projects\\Job 1';

/** What the URL parser hands to protocol.handle for a given URL string. */
const pathnameOf = (url: string): string => new URL(url).pathname;

describe('resolveInsideRoot (URL pathname -> file below root)', () => {
  it('accepts ordinary files, including spaces and non-ASCII names', () => {
    expect(resolveInsideRoot(ROOT, '/tiles/3/0_0.png')).toEqual({ ok: true, path: below('tiles', '3', '0_0.png'), segments: ['tiles', '3', '0_0.png'] });
    expect(resolveInsideRoot(ROOT, pathnameOf('ptk://project/sources/Level 2 – plan (rev B).pdf'))).toMatchObject({
      ok: true,
      path: below('sources', 'Level 2 – plan (rev B).pdf'),
    });
  });

  it.each([
    ['plain ../ (already collapsed by the URL parser, stays inside)', 'ptk://project/a/../../etc/passwd', true],
    ['%2e%2e segments (the URL parser collapses these too)', 'ptk://project/a/%2e%2e/%2e%2e/etc/passwd', true],
    ['encoded slash hiding a traversal', 'ptk://project/..%2f..%2fetc%2fpasswd', false],
    ['encoded backslash hiding a traversal', 'ptk://project/..%5c..%5cWindows%5cwin.ini', false],
    ['double-encoded traversal stays a literal name', 'ptk://project/%252e%252e%252fetc%252fpasswd', true],
    ['NUL byte', 'ptk://project/a.png%00.txt', false],
    ['drive letter', 'ptk://project/C:/Windows/win.ini', false],
    ['encoded drive letter', 'ptk://project/C%3A%5CWindows%5Cwin.ini', false],
    ['alternate data stream', 'ptk://project/sheet.pdf::$DATA', false],
    ['trailing dot', 'ptk://project/secret.txt.', false],
    ['trailing space', 'ptk://project/secret.txt%20', false],
    ['device name', 'ptk://project/NUL', false],
    ['device name with extension', 'ptk://project/tiles/con.png', false],
    ['empty segment', 'ptk://project/tiles//x.png', false],
    ['directory itself', 'ptk://project/', false],
    ['malformed escape', 'ptk://project/%E0%A4%A', false],
  ])('%s', (_name, url, allowed) => {
    const result = resolveInsideRoot(ROOT, pathnameOf(url));
    expect(result.ok).toBe(allowed);
    if (result.ok) expect(result.path.startsWith(ROOT + path.sep)).toBe(true);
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
        [POSIX_ROOT, path.posix],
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

  it('applies the same rules with POSIX paths and with Windows paths, on any platform', () => {
    expect(resolveInsideRoot(POSIX_ROOT, '/tiles/0/1_2.png', path.posix)).toMatchObject({ ok: true, path: '/srv/project/tiles/0/1_2.png' });
    expect(resolveInsideRoot(WIN_ROOT, '/tiles/0/1_2.png', path.win32)).toMatchObject({ ok: true, path: `${WIN_ROOT}\\tiles\\0\\1_2.png` });
    expect(resolveInsideRoot(WIN_ROOT, '/..%5C..%5C..%5CNTUSER.DAT', path.win32).ok).toBe(false);
    expect(resolveInsideRoot(WIN_ROOT, '/%5C%5Cserver%5Cshare%5Cx', path.win32).ok).toBe(false);
    expect(resolveInsideRoot(POSIX_ROOT, '/..%2F..%2Fetc%2Fpasswd', path.posix).ok).toBe(false);
  });
});

describe('resolveRelPathInsideRoot (relative path from IPC)', () => {
  it('accepts a/b/c and refuses anything else', () => {
    expect(resolveRelPathInsideRoot(ROOT, 'tiles/0/1.png')).toMatchObject({ ok: true, path: below('tiles', '0', '1.png') });
    for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'a\\..\\x', 'C:\\x', '', 'a//b', 'a/./b', 'x\u0000y']) {
      expect(resolveRelPathInsideRoot(ROOT, bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(resolveRelPathInsideRoot(ROOT, 42 as unknown as string).ok).toBe(false);
  });

  it('resolveSegmentsInsideRoot refuses no segments, and a segment that is not a string', () => {
    expect(resolveSegmentsInsideRoot(ROOT, []).ok).toBe(false);
    expect(resolveSegmentsInsideRoot(ROOT, ['a', 7 as unknown as string]).ok).toBe(false);
    expect(resolveSegmentsInsideRoot(ROOT, ['a', 'b'])).toEqual({ ok: true, path: below('a', 'b'), segments: ['a', 'b'] });
  });
});

describe('segmentProblem', () => {
  it('uses the one device-name test of the core', () => {
    for (const name of ['CON', 'con', 'NUL', 'nul.txt', 'COM1', 'LPT9', 'AUX', 'PRN', 'NUL .txt', 'COM0', 'con.backup']) {
      expect(isWindowsDeviceName(name), name).toBe(true);
      expect(segmentProblem(name), name).toBe('reserved device name');
    }
    for (const name of ['CONSOLE', 'COM10', 'nullable', 'Boiler Room', '_CON']) {
      expect(isWindowsDeviceName(name), name).toBe(false);
      expect(segmentProblem(name), name).toBeNull();
    }
  });

  it('names the problem of each kind of bad segment', () => {
    expect(segmentProblem('')).toBe('empty segment');
    expect(segmentProblem('.')).toBe('dot segment');
    expect(segmentProblem('..')).toBe('dot segment');
    expect(segmentProblem('a/b')).toBe('path separator inside a segment');
    expect(segmentProblem('a\\b')).toBe('path separator inside a segment');
    expect(segmentProblem('C:')).toBe('colon in segment');
    expect(segmentProblem('a\u0000b')).toBe('control character');
    expect(segmentProblem('a\u007f')).toBe('control character');
    expect(segmentProblem('name.')).toBe('trailing dot or space');
    expect(segmentProblem('name ')).toBe('trailing dot or space');
    expect(segmentProblem('Level 2 – plan (rev B).pdf')).toBeNull();
  });

  it('accepts every folder name the core makes for a project, whatever the project is called', () => {
    const nasty = fc.constantFrom('..', '.', '/', '\\', ':', '*', '?', '"', '<', '>', '|', ' ', '\u0000', '\t', 'CON', 'nul', 'COM1', 'LPT1.', 'Archive', '~', '$', '%2e', '\u202e', 'é', '日本');
    const name = fc.oneof(fc.string({ maxLength: 80 }), fc.array(nasty, { maxLength: 12 }).map((parts) => parts.join('')), fc.string({ unit: 'grapheme', maxLength: 60 }));
    fc.assert(
      fc.property(name, fc.array(fc.string({ maxLength: 20 }), { maxLength: 4 }), (projectName, taken) => {
        const folder = projectFolderName(projectName, taken);
        expect(segmentProblem(folder), JSON.stringify(folder)).toBeNull();
        for (const impl of [path.posix, path.win32]) {
          const root = impl === path.posix ? POSIX_ROOT : WIN_ROOT;
          const result = resolveSegmentsInsideRoot(root, [folder], impl);
          expect(result.ok, JSON.stringify(folder)).toBe(true);
          if (result.ok) expect(result.path).toBe(root + impl.sep + folder);
        }
      }),
      { numRuns: 2000 },
    );
  });
});

describe('isInside', () => {
  it('is true only strictly below the root', () => {
    for (const impl of [path.posix, path.win32]) {
      const root = impl === path.posix ? POSIX_ROOT : WIN_ROOT;
      expect(isInside(root, root + impl.sep + 'a', impl)).toBe(true);
      expect(isInside(root, root, impl)).toBe(false);
      expect(isInside(root, `${root}-other${impl.sep}a`, impl)).toBe(false);
      expect(isInside(root, root + impl.sep, impl)).toBe(false);
      expect(isInside(root + impl.sep, root + impl.sep + 'a', impl)).toBe(true);
    }
  });
});

describe('createRealPathGuard (real paths: a link cannot redirect a write)', () => {
  const base = path.join(tmpDir, `unit-guard-${String(process.pid)}`);
  const root = path.join(base, 'library');
  const outside = path.join(base, 'elsewhere');
  let linkMade = false;

  beforeAll(async () => {
    await nodeFs.rm(base, { recursive: true, force: true });
    await nodeFs.mkdir(path.join(root, 'Job 1', 'sources'), { recursive: true });
    await nodeFs.mkdir(path.join(outside, 'target'), { recursive: true });
    try {
      // A junction on Windows (no special rights needed), a symbolic link elsewhere.
      await nodeFs.symlink(path.join(outside, 'target'), path.join(root, 'Linked'), 'junction');
      await nodeFs.symlink(outside, path.join(root, 'Job 1', 'sources', 'escape'), 'junction');
      linkMade = true;
    } catch {
      linkMade = false;
    }
  });
  afterAll(async () => {
    await nodeFs.rm(base, { recursive: true, force: true });
  });

  it('accepts a real folder inside the root and gives its real path', async () => {
    const guard = createRealPathGuard();
    const result = await guard.checkFolder(root, path.join(root, 'Job 1'));
    expect(result).toEqual({ ok: true, realFolder: await nodeFs.realpath(path.join(root, 'Job 1')) });
    expect((await guard.checkFolder(root, path.join(root, 'Job 1', 'sources'))).ok).toBe(true);
  });

  it('refuses the root itself unless asked, a folder outside, a folder that does not exist, and a bad name on the way', async () => {
    const guard = createRealPathGuard();
    expect(await guard.checkFolder(root, root)).toEqual({ ok: false, reason: 'the root itself is not a target' });
    expect((await guard.checkFolder(root, root, { allowRoot: true })).ok).toBe(true);
    expect(await guard.checkFolder(root, outside)).toMatchObject({ ok: false });
    expect(await guard.checkFolder(root, path.join(root, '..', 'elsewhere'))).toMatchObject({ ok: false });
    expect(await guard.checkFolder(root, path.join(root, 'Missing'))).toEqual({ ok: false, reason: 'cannot resolve the folder (ENOENT)' });
    expect(await guard.checkFolder(root, path.join(root, 'NUL', 'x'))).toEqual({ ok: false, reason: 'reserved device name' });
    expect(await guard.checkFolder(root, path.join(root, 'name.', 'x'))).toEqual({ ok: false, reason: 'trailing dot or space' });
  });

  it('refuses a link or junction that leads out of the root, at any depth', async (context) => {
    if (!linkMade) context.skip();
    const guard = createRealPathGuard();
    expect(await guard.checkFolder(root, path.join(root, 'Linked'))).toEqual({ ok: false, reason: 'resolves outside root' });
    expect(await guard.checkFolder(root, path.join(root, 'Job 1', 'sources', 'escape'))).toEqual({ ok: false, reason: 'resolves outside root' });
    expect(await guard.checkFolder(root, path.join(root, 'Job 1', 'sources', 'escape', 'target'))).toEqual({ ok: false, reason: 'resolves outside root' });
  });

  it('remembers a folder that passed, and asks again for one that did not', async () => {
    const calls: string[] = [];
    const guard = createRealPathGuard(async (p) => {
      calls.push(p);
      return nodeFs.realpath(p);
    });
    const folder = path.join(root, 'Job 1');
    expect((await guard.checkFolder(root, folder)).ok).toBe(true);
    expect((await guard.checkFolder(root, folder)).ok).toBe(true);
    expect(calls).toHaveLength(2); // root and folder, once
    expect((await guard.checkFolder(root, path.join(root, 'Missing'))).ok).toBe(false);
    expect((await guard.checkFolder(root, path.join(root, 'Missing'))).ok).toBe(false);
    expect(calls).toHaveLength(6);
  });

  it('applies the Windows rules to Windows paths (injected real paths)', async () => {
    const real = new Map([
      [WIN_ROOT, WIN_ROOT],
      [`${WIN_ROOT}\\Job`, `${WIN_ROOT}\\Job`],
      [`${WIN_ROOT}\\Junction`, 'D:\\Elsewhere'],
      [`${WIN_ROOT}\\Short~1`, `${WIN_ROOT}\\Shortened Name`],
    ]);
    const guard = createRealPathGuard((p) => {
      const found = real.get(p);
      return found !== undefined ? Promise.resolve(found) : Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    }, path.win32);
    expect(await guard.checkFolder(WIN_ROOT, `${WIN_ROOT}\\Job`)).toEqual({ ok: true, realFolder: `${WIN_ROOT}\\Job` });
    expect(await guard.checkFolder(WIN_ROOT, `${WIN_ROOT}\\Junction`)).toEqual({ ok: false, reason: 'resolves outside root' });
    expect(await guard.checkFolder(WIN_ROOT, `${WIN_ROOT}\\Short~1`)).toEqual({ ok: true, realFolder: `${WIN_ROOT}\\Shortened Name` });
    expect(await guard.checkFolder(WIN_ROOT, 'C:\\Windows')).toMatchObject({ ok: false });
    expect(await guard.checkFolder(WIN_ROOT, 'D:\\Users')).toEqual({ ok: false, reason: 'outside root' });
    expect(await guard.checkFolder(WIN_ROOT, `${WIN_ROOT}\\COM1`)).toEqual({ ok: false, reason: 'reserved device name' });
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
