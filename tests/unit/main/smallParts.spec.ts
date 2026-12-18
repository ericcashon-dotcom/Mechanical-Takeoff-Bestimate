import nodeFs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { tmpDir } from '../../../scripts/paths.mjs';
import { createHandleTable } from '../../../src/main/handles';
import { createFileLogger, describeError, formatLogLine, sanitizeLogMessage } from '../../../src/main/log';
import { createKeyedQueue } from '../../../src/main/saveQueue';
import { allowedSchemes, describeBlockedUrl, lockDownSession } from '../../../src/main/session';
import { resolveStorageRoots } from '../../../src/main/storageRoots';
import type { StorageInputs } from '../../../src/main/storageRoots';

const scratch = path.join(tmpDir, `unit-parts-${String(process.pid)}`);
afterAll(() => nodeFs.rmSync(scratch, { recursive: true, force: true }));

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('handle table (section 12, rules 1 and 2)', () => {
  it('issues one opaque handle per folder and resolves only what it issued', () => {
    const table = createHandleTable();
    const a = table.issue('Job A', '/lib/Job A');
    const b = table.issue('Job B', '/lib/Job B');
    expect(a.handle).toMatch(/^ph_[0-9a-f]{32}$/);
    expect(a.handle).not.toBe(b.handle);
    expect(a.handle).not.toContain('Job');
    expect(table.issue('Job A', '/lib/Job A')).toBe(a);
    expect(table.size).toBe(2);
    expect(table.resolve(a.handle)).toBe(a);
    expect(a.open).toBe(false);
    for (const forged of [`ph_${'0'.repeat(32)}`, a.handle.toUpperCase(), `${a.handle} `, '/lib/Job A', 'Job A', '', null, undefined, 7, {}, [a.handle]]) {
      expect(table.resolve(forged)).toBeNull();
    }
  });

  it('a handle of one run means nothing in the next', () => {
    const first = createHandleTable().issue('Job', '/lib/Job');
    expect(createHandleTable().resolve(first.handle)).toBeNull();
  });

  it('never issues the same handle twice, even when the generator repeats itself', () => {
    const values = ['a'.repeat(32), 'a'.repeat(32), 'b'.repeat(32)];
    const table = createHandleTable(() => values.shift() ?? 'c'.repeat(32));
    expect(table.issue('1', '/1').handle).toBe(`ph_${'a'.repeat(32)}`);
    expect(table.issue('2', '/2').handle).toBe(`ph_${'b'.repeat(32)}`);
    expect(() => createHandleTable(() => 'not hex').issue('x', '/x')).toThrow(/malformed/);
  });
});

describe('keyed queue (writes to one project never overlap)', () => {
  it('runs the tasks of one key strictly one after the other, in order', async () => {
    const queue = createKeyedQueue();
    const events: string[] = [];
    let running = 0;
    let most = 0;
    const task = (name: string, ms: number) => async (): Promise<string> => {
      running += 1;
      most = Math.max(most, running);
      events.push(`start ${name}`);
      await sleep(ms);
      events.push(`end ${name}`);
      running -= 1;
      return name;
    };
    const results = await Promise.all([queue.run('k', task('1', 30)), queue.run('k', task('2', 1)), queue.run('k', task('3', 10))]);
    expect(results).toEqual(['1', '2', '3']);
    expect(events).toEqual(['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
    expect(most).toBe(1);
    expect(queue.pending('k')).toBe(0);
  });

  it('lets different keys run side by side, and a failed task does not hold up the next', async () => {
    const queue = createKeyedQueue();
    const order: string[] = [];
    const slow = queue.run('a', async () => {
      await sleep(40);
      order.push('a');
    });
    const fast = queue.run('b', async () => {
      await Promise.resolve();
      order.push('b');
    });
    expect(queue.pending('a')).toBe(1);
    await Promise.all([slow, fast]);
    expect(order).toEqual(['b', 'a']);

    const failing = queue.run('a', () => Promise.reject(new Error('disk full')));
    const after = queue.run('a', () => Promise.resolve('still runs'));
    expect(queue.pending('a')).toBe(2);
    await expect(failing).rejects.toThrow('disk full');
    await expect(after).resolves.toBe('still runs');
    await sleep(0);
    expect(queue.pending('a')).toBe(0);
  });
});

describe('storage roots (section 7)', () => {
  const win = path.win32;
  const base: StorageInputs = {
    env: {},
    documents: 'C:\\Users\\est\\Documents',
    userData: 'C:\\Users\\est\\AppData\\Roaming\\Pipe Takeoff',
    localAppData: 'C:\\Users\\est\\AppData\\Local',
    userDataDirSwitch: false,
    packaged: true,
    testMode: false,
  };

  it('puts each kind of file where section 7 says, on Windows', () => {
    expect(resolveStorageRoots(base, win)).toEqual({
      libraryDir: 'C:\\Users\\est\\Documents\\Pipe Takeoff\\Projects',
      cacheDir: 'C:\\Users\\est\\AppData\\Local\\Pipe Takeoff\\TileCache',
      sessionDataDir: 'C:\\Users\\est\\AppData\\Local\\Pipe Takeoff\\Chromium',
      userDataDir: 'C:\\Users\\est\\AppData\\Roaming\\Pipe Takeoff',
      logsDir: 'C:\\Users\\est\\AppData\\Roaming\\Pipe Takeoff\\logs',
      ignoredOverrides: [],
    });
  });

  it('ignores the overrides in an installed program started normally, and says which', () => {
    const roots = resolveStorageRoots({ ...base, env: { PTK_LIBRARY_DIR: 'D:\\evil', PTK_CACHE_DIR: 'D:\\evil-cache' } }, win);
    expect(roots.libraryDir).toBe('C:\\Users\\est\\Documents\\Pipe Takeoff\\Projects');
    expect(roots.cacheDir).toBe('C:\\Users\\est\\AppData\\Local\\Pipe Takeoff\\TileCache');
    expect(roots.ignoredOverrides).toEqual(['PTK_LIBRARY_DIR', 'PTK_CACHE_DIR']);
  });

  it('honours the overrides when unpackaged, or under the test switch', () => {
    const env = { PTK_LIBRARY_DIR: 'D:\\t\\lib', PTK_CACHE_DIR: 'D:\\t\\cache' };
    for (const inputs of [
      { ...base, env, packaged: false },
      { ...base, env, testMode: true },
    ]) {
      const roots = resolveStorageRoots(inputs, win);
      expect(roots.libraryDir).toBe('D:\\t\\lib');
      expect(roots.cacheDir).toBe('D:\\t\\cache');
      expect(roots.ignoredOverrides).toEqual([]);
    }
    // An empty value is no override.
    expect(resolveStorageRoots({ ...base, env: { PTK_LIBRARY_DIR: '  ' }, packaged: false }, win).libraryDir).toBe('C:\\Users\\est\\Documents\\Pipe Takeoff\\Projects');
  });

  it('keeps everything of a test run below --user-data-dir, and has no LocalAppData off Windows', () => {
    const test = resolveStorageRoots({ ...base, userData: 'D:\\t\\ud', userDataDirSwitch: true, testMode: true }, win);
    expect(test.sessionDataDir).toBe('D:\\t\\ud\\Local\\Chromium');
    expect(test.cacheDir).toBe('D:\\t\\ud\\Local\\TileCache');
    expect(test.logsDir).toBe('D:\\t\\ud\\logs');
    const linux = resolveStorageRoots({ ...base, documents: '/home/u/Documents', userData: '/home/u/.config/Pipe Takeoff', localAppData: null, packaged: false }, path.posix);
    expect(linux.libraryDir).toBe('/home/u/Documents/Pipe Takeoff/Projects');
    expect(linux.sessionDataDir).toBe('/home/u/.config/Pipe Takeoff/Local/Chromium');
  });
});

describe('log file', () => {
  it('writes one line per entry and never lets a message forge a second line', () => {
    expect(sanitizeLogMessage('a\nb\rc\td\u0000e\u2028f')).toBe('a\\nb\\rc\\td\\u0000e\\u2028f');
    expect(formatLogLine(new Date('2026-12-18T10:00:00.000Z'), 'warn', 'page', 'x\n2026-12-18T10:00:00.000Z ERROR [main] forged')).toBe(
      '2026-12-18T10:00:00.000Z WARN  [page] x\\n2026-12-18T10:00:00.000Z ERROR [main] forged\n',
    );
    expect(describeError(new Error('boom'))).toContain('Error: boom');
    expect(describeError('text')).toBe('text');
    expect(describeError({ code: 5 })).toBe('{"code":5}');
  });

  it('appends to <logs>/main.log, echoes when asked, and keeps a capped number of files', () => {
    const dir = path.join(scratch, 'logs');
    const echoed: string[] = [];
    const logger = createFileLogger(dir, { maxBytes: 300, filesKept: 3, now: () => new Date('2026-12-18T10:00:00.000Z'), echo: (line) => echoed.push(line) });
    expect(logger.file).toBe(path.join(dir, 'main.log'));
    logger.info('first');
    logger.error('second');
    logger.log('debug', 'page', 'third');
    expect(nodeFs.readFileSync(logger.file, 'utf8')).toBe(
      '2026-12-18T10:00:00.000Z INFO  [main] first\n2026-12-18T10:00:00.000Z ERROR [main] second\n2026-12-18T10:00:00.000Z DEBUG [page] third\n',
    );
    expect(echoed).toHaveLength(3);
    for (let i = 0; i < 40; i++) logger.warn(`line ${String(i)} ${'x'.repeat(40)}`);
    const files = nodeFs.readdirSync(dir).sort();
    expect(files).toEqual(['main.1.log', 'main.2.log', 'main.log']);
    for (const file of files) expect(nodeFs.statSync(path.join(dir, file)).size).toBeLessThanOrEqual(300);
    expect(nodeFs.readFileSync(logger.file, 'utf8')).toContain('line 39');

    // A second logger on the same folder carries on in the same file.
    createFileLogger(dir, { maxBytes: 300 }).info('again');
    expect(nodeFs.readFileSync(logger.file, 'utf8')).toContain('again');
  });

  it('never throws when the folder cannot be used', () => {
    const blocker = path.join(scratch, 'a-file');
    nodeFs.mkdirSync(scratch, { recursive: true });
    nodeFs.writeFileSync(blocker, 'x');
    const logger = createFileLogger(path.join(blocker, 'logs'));
    expect(() => logger.error('nowhere to go')).not.toThrow();
  });
});

describe('session lock-down (section 15)', () => {
  it('allows exactly app:, ptk:, blob: and data:, plus devtools: under the test switch', () => {
    expect([...allowedSchemes(false)].sort()).toEqual(['app:', 'blob:', 'data:', 'ptk:']);
    expect([...allowedSchemes(true)].sort()).toEqual(['app:', 'blob:', 'data:', 'devtools:', 'ptk:']);
  });

  it('describes a blocked address by scheme and host only', () => {
    expect(describeBlockedUrl('https://example.com/path/secret?token=1')).toBe('https://example.com');
    expect(describeBlockedUrl('file:///C:/Users/est/secret.txt')).toBe('file:');
    expect(describeBlockedUrl('not an address')).toBe('(unreadable address)');
  });

  it('cancels every request off the list, denies every permission, and empties the spellchecker languages', () => {
    const lines: string[] = [];
    const log = { log: () => undefined, debug: () => undefined, info: () => undefined, warn: (m: string) => void lines.push(m), error: () => undefined, file: '' };
    const calls: Record<string, unknown> = {};
    type BeforeRequest = (details: { url: string }, callback: (response: { cancel?: boolean }) => void) => void;
    let beforeRequest: BeforeRequest | null = null;
    let permissionRequest: ((contents: unknown, permission: string, callback: (granted: boolean) => void) => void) | null = null;
    let permissionCheck: (() => boolean) | null = null;
    const fake = {
      setSpellCheckerLanguages: (languages: string[]) => (calls.languages = languages),
      setSpellCheckerEnabled: (enabled: boolean) => (calls.spellcheck = enabled),
      webRequest: { onBeforeRequest: (listener: BeforeRequest) => (beforeRequest = listener) },
      setPermissionRequestHandler: (handler: typeof permissionRequest) => (permissionRequest = handler),
      setPermissionCheckHandler: (handler: typeof permissionCheck) => (permissionCheck = handler),
    };
    lockDownSession(fake as unknown as Parameters<typeof lockDownSession>[0], { testMode: false, log });
    expect(calls).toEqual({ languages: [], spellcheck: false });

    const outcome = (url: string): boolean => {
      let cancelled = false;
      (beforeRequest)?.({ url }, (response) => (cancelled = response.cancel === true));
      return cancelled;
    };
    for (const url of ['app://renderer/index.html', 'ptk://project/x/sources/y.pdf', 'blob:app://renderer/123', 'data:image/png;base64,AAAA']) expect(outcome(url), url).toBe(false);
    for (const url of ['https://example.com/', 'http://localhost:3000/', 'ws://example.com/', 'file:///etc/passwd', 'chrome://gpu', 'about:blank', 'devtools://devtools/x', 'ftp://x/', 'not an address']) {
      expect(outcome(url), url).toBe(true);
    }
    expect(lines).toContain('blocked request to https://example.com');
    expect(lines.join('\n')).not.toContain('passwd');

    let granted: boolean | null = null;
    (permissionRequest as ((c: unknown, p: string, cb: (g: boolean) => void) => void) | null)?.({}, 'geolocation', (g) => (granted = g));
    expect(granted).toBe(false);
    expect((permissionCheck as (() => boolean) | null)?.()).toBe(false);
  });
});
