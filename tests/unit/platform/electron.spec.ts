import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElectronPlatform, hasElectronNative } from '../../../src/platform/electron';
import { NotImplementedInThisStage, PlatformError, SourceMissingError } from '../../../src/platform/types';
import type { ProjectHandle, SourceReader } from '../../../src/platform/types';
import { IPC_NAMES } from '../../../src/shared/ipc';
import type { AppInfo, IpcName, IpcReply } from '../../../src/shared/ipc';

/**
 * The Electron backend of the page, against a stand-in for `window.ptkNative`: every reply
 * envelope becomes a value or a thrown, typed error. (The real bridge is exercised by the
 * end-to-end suite.)
 */
const HANDLE = `ph_${'a'.repeat(32)}` as ProjectHandle;
const ID = 'abcdefghjkmn';
const INFO: AppInfo = { appVersion: '0.1.0', testMode: false, packaged: true, logLocation: 'somewhere/main.log', versions: { electron: '45.8.1', chrome: '156', node: '24' } };

function install(replies: Partial<Record<IpcName, IpcReply<unknown>>>): { calls: [IpcName, unknown[]][] } {
  const calls: [IpcName, unknown[]][] = [];
  const native: Record<string, unknown> = { testMode: false };
  for (const name of IPC_NAMES) {
    native[name] = (...args: unknown[]) => {
      calls.push([name, args]);
      return Promise.resolve(replies[name] ?? { kind: 'error', error: { code: 'not-implemented', message: 'x', member: `member of ${name}` } });
    };
  }
  (globalThis as Record<string, unknown>).window = { ptkNative: native };
  return { calls };
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

describe('the Electron backend', () => {
  it('is only there when the preload script has run', async () => {
    (globalThis as Record<string, unknown>).window = {};
    expect(hasElectronNative()).toBe(false);
    await expect(createElectronPlatform()).rejects.toThrow(/preload script did not run/);
    install({});
    expect(hasElectronNative()).toBe(true);
  });

  it('returns the value of a reply and passes the arguments through unchanged', async () => {
    const { calls } = install({
      appInfo: { kind: 'value', value: INFO },
      libraryList: { kind: 'value', value: [] },
      libraryCreate: { kind: 'value', value: HANDLE },
      projectSave: { kind: 'value', value: { ok: true } },
      shellStartupNotice: { kind: 'value', value: { kind: 'window-reopened' } },
      shellLog: { kind: 'value', value: undefined },
    });
    const { platform, info } = await createElectronPlatform();
    expect(info).toEqual(INFO);
    expect(platform.kind).toBe('electron');
    expect(platform.appVersion).toBe('0.1.0');
    await expect(platform.library.list()).resolves.toEqual([]);
    await expect(platform.library.create({ name: 'Job', jobNumber: '' })).resolves.toBe(HANDLE);
    const file = { any: 'thing' };
    await expect(platform.project.save(HANDLE, file as never)).resolves.toEqual({ ok: true });
    await expect(platform.shell.startupNotice()).resolves.toEqual({ kind: 'window-reopened' });
    platform.shell.log('info', 'hello');
    expect(calls).toEqual([
      ['appInfo', []],
      ['libraryList', []],
      ['libraryCreate', [{ name: 'Job', jobNumber: '' }]],
      ['projectSave', [HANDLE, file]],
      ['shellStartupNotice', []],
      ['shellLog', ['info', 'hello']],
    ]);
  });

  it('throws a refused or failed reply as PlatformError with its code and plain message', async () => {
    install({
      appInfo: { kind: 'value', value: INFO },
      projectLoad: { kind: 'error', error: { code: 'refused', message: 'Refused: the project handle is not well formed.' } },
      libraryList: { kind: 'error', error: { code: 'failed', message: 'The program hit a problem (EACCES). The log file has the details.' } },
    });
    const { platform } = await createElectronPlatform();
    const refused = await platform.project.load(HANDLE).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(PlatformError);
    expect(refused).toMatchObject({ code: 'refused', message: 'Refused: the project handle is not well formed.' });
    const failed = await platform.library.list().catch((err: unknown) => err);
    expect(failed).toMatchObject({ code: 'failed', message: 'The program hit a problem (EACCES). The log file has the details.' });
    expect(failed).not.toBeInstanceOf(NotImplementedInThisStage);
  });

  it('throws NotImplementedInThisStage naming the member for everything a later stage builds', async () => {
    install({ appInfo: { kind: 'value', value: INFO } });
    const { platform } = await createElectronPlatform();
    const viaMain = await platform.tiles.retain({} as never).catch((err: unknown) => err);
    expect(viaMain).toBeInstanceOf(NotImplementedInThisStage);
    expect((viaMain as NotImplementedInThisStage).member).toBe('member of tilesRetain');
  });

  it('tiles.read and thumbs.read turn the bytes of a reply into a typed Blob, and "not there" into null', async () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const { calls } = install({ appInfo: { kind: 'value', value: INFO }, tilesRead: { kind: 'value', value: bytes }, thumbsRead: { kind: 'value', value: null } });
    const { platform } = await createElectronPlatform();
    const set = { projectId: ID, sheetId: ID, recipeId: '0123456789abcdef' };
    const webp = await platform.tiles.read({ set, name: '0/0_0.webp' });
    expect(webp?.type).toBe('image/webp');
    expect(new Uint8Array(await (webp!).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect((await platform.tiles.read({ set, name: '0/0_0.jpg' }))?.type).toBe('image/jpeg');
    expect((await platform.tiles.read({ set, name: 'manifest.json' }))?.type).toBe('application/json');
    await expect(platform.thumbs.read(HANDLE, ID)).resolves.toBeNull();
    expect(calls.slice(1).map(([name]) => name)).toEqual(['tilesRead', 'tilesRead', 'tilesRead', 'thumbsRead']);
  });
});

describe('sources.reader over ptk://', () => {
  const FILE = `${ID}.pdf`;
  const URL_OF_FILE = `ptk://project/${HANDLE}/sources/${FILE}`;
  const CONTENT = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);

  /** A stand-in for main's ptk:// handler (src/main/localFiles.ts): byte ranges over `content`. */
  function ranged(content: Uint8Array | null, seen: { url: string; range: string | null }[]): (url: string, init?: RequestInit) => Promise<Response> {
    return (url, init) => {
      const range = new Headers(init?.headers).get('range');
      seen.push({ url, range });
      if (content === null) return Promise.resolve(new Response(null, { status: 404 }));
      const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
      if (match === null) return Promise.resolve(new Response(content.slice(), { status: 200, headers: { 'content-length': String(content.length) } }));
      const first = Number(match[1]);
      const last = Math.min(Number(match[2]), content.length - 1);
      if (first >= content.length) return Promise.resolve(new Response(null, { status: 416, headers: { 'content-range': `bytes */${String(content.length)}` } }));
      return Promise.resolve(new Response(content.slice(first, last + 1), { status: 206, headers: { 'content-range': `bytes ${String(first)}-${String(last)}/${String(content.length)}` } }));
    };
  }

  async function readerFor(content: Uint8Array | null, file = FILE, handle = HANDLE): Promise<{ reader: SourceReader; seen: { url: string; range: string | null }[] }> {
    install({ appInfo: { kind: 'value', value: INFO } });
    const seen: { url: string; range: string | null }[] = [];
    const { platform } = await createElectronPlatform({ fetch: ranged(content, seen) });
    return { reader: platform.sources.reader(handle, file), seen };
  }

  it('has the ptk:// address of the stored file, built from the handle and the bare name', async () => {
    const { reader, seen } = await readerFor(CONTENT);
    expect(reader.url).toBe(URL_OF_FILE);
    expect(seen).toEqual([]); // making a reader reads nothing
  });

  it('size asks for one byte and reads the size from the answer', async () => {
    const { reader, seen } = await readerFor(CONTENT);
    await expect(reader.size()).resolves.toBe(1000);
    expect(seen).toEqual([{ url: URL_OF_FILE, range: 'bytes=0-0' }]);
    await expect((await readerFor(new Uint8Array(0))).reader.size()).resolves.toBe(0);
  });

  it('read gives the bytes from start (inclusive) to end (exclusive)', async () => {
    const { reader, seen } = await readerFor(CONTENT);
    expect(new Uint8Array(await reader.read(0, 10))).toEqual(CONTENT.slice(0, 10));
    expect(new Uint8Array(await reader.read(990, 1000))).toEqual(CONTENT.slice(990));
    expect(new Uint8Array(await reader.read(0, 1000))).toEqual(CONTENT);
    expect(seen.map((s) => s.range)).toEqual(['bytes=0-9', 'bytes=990-999', 'bytes=0-999']);
  });

  it('an end past the end of the file gives the bytes up to the end; an empty range asks nothing', async () => {
    const { reader, seen } = await readerFor(CONTENT);
    expect(new Uint8Array(await reader.read(995, 5000))).toEqual(CONTENT.slice(995));
    expect((await reader.read(1000, 2000)).byteLength).toBe(0);
    expect((await reader.read(5000, 6000)).byteLength).toBe(0);
    const before = seen.length;
    expect((await reader.read(7, 7)).byteLength).toBe(0);
    expect(seen).toHaveLength(before);
  });

  it('a range that is not two whole numbers in order is refused before anything is fetched', async () => {
    const { reader, seen } = await readerFor(CONTENT);
    for (const [start, end] of [[-1, 5], [5, 4], [0.5, 2], [0, Number.NaN], [0, Infinity], ['0', 5], [0, 2 ** 53]] as [number, number][]) {
      const thrown = await reader.read(start, end).catch((err: unknown) => err);
      expect(thrown, `${String(start)}..${String(end)}`).toBeInstanceOf(PlatformError);
      expect((thrown as PlatformError).code).toBe('refused');
    }
    expect(seen).toEqual([]);
  });

  it('a stored file that is not there is SourceMissingError, from size and from read', async () => {
    const { reader } = await readerFor(null);
    const fromSize = await reader.size().catch((err: unknown) => err);
    expect(fromSize).toBeInstanceOf(SourceMissingError);
    expect(fromSize).toMatchObject({ code: 'failed', file: FILE, message: `The drawing file ${FILE} was not found in the project.` });
    await expect(reader.read(0, 10)).rejects.toBeInstanceOf(SourceMissingError);
  });

  it('a name that is not a bare <id>.<ext>, or a handle of the wrong form, never becomes an address', async () => {
    install({ appInfo: { kind: 'value', value: INFO } });
    const seen: { url: string; range: string | null }[] = [];
    const { platform } = await createElectronPlatform({ fetch: ranged(CONTENT, seen) });
    for (const file of [`../${FILE}`, 'project.json', `${ID}.exe`, `sources/${FILE}`, `${ID}.pdf/..`, 'C:\\Users\\someone\\a.pdf', '', 5, null]) {
      let thrown: unknown = null;
      try {
        platform.sources.reader(HANDLE, file as never);
      } catch (err) {
        thrown = err;
      }
      expect(thrown, String(file)).toBeInstanceOf(PlatformError);
      expect((thrown as PlatformError).code).toBe('refused');
      expect((thrown as PlatformError).message).not.toContain('someone');
    }
    expect(() => platform.sources.reader('ph_not-a-handle' as ProjectHandle, FILE)).toThrow(PlatformError);
    expect(seen).toEqual([]);
  });

  it('a failed request or an unexpected status is a PlatformError that names the file, never a path', async () => {
    install({ appInfo: { kind: 'value', value: INFO } });
    const failing = await createElectronPlatform({ fetch: () => Promise.reject(new TypeError('Failed to fetch')) });
    const thrown = await failing.platform.sources.reader(HANDLE, FILE).read(0, 4).catch((err: unknown) => err);
    expect(thrown).toMatchObject({ code: 'failed', message: `The drawing file ${FILE} could not be read (Failed to fetch).` });
    const odd = await createElectronPlatform({ fetch: () => Promise.resolve(new Response('no', { status: 403 })) });
    await expect(odd.platform.sources.reader(HANDLE, FILE).read(0, 4)).rejects.toMatchObject({ code: 'failed', message: `The drawing file ${FILE} could not be read (status 403).` });
    await expect(odd.platform.sources.reader(HANDLE, FILE).size()).rejects.toMatchObject({ code: 'failed' });
  });
});

describe('shell.onCloseRequested', () => {
  /** A stand-in for main's close gate: `ask()` is the window being asked to close. */
  function gate(): { native: Record<string, unknown>; ask(reason?: string): Promise<string>; answers: [number, string][]; asking: number[]; waits: () => number; lines: string[] } {
    const { calls } = install({ appInfo: { kind: 'value', value: INFO } });
    const native = (globalThis as unknown as { window: { ptkNative: Record<string, unknown> } }).window.ptkNative;
    let waiter: ((reply: IpcReply<{ id: number } | null>) => void) | null = null;
    let nextId = 1;
    const answers: [number, string][] = [];
    const asking: number[] = [];
    const lines: string[] = [];
    let onAnswer: ((answer: string) => void) | null = null;
    let waits = 0;
    native.shellCloseRequested = () => {
      waits += 1;
      return new Promise((resolve) => {
        waiter = resolve;
      });
    };
    native.shellCloseAnswer = (id: number, answer: string) => {
      answers.push([id, answer]);
      onAnswer?.(answer);
      return Promise.resolve({ kind: 'value', value: undefined });
    };
    native.shellCloseAsking = (id: number) => {
      asking.push(id);
      return Promise.resolve({ kind: 'value', value: undefined });
    };
    native.shellLog = (level: string, message: string) => {
      lines.push(`${level} ${message}`);
      return Promise.resolve({ kind: 'value', value: undefined });
    };
    void calls;
    return {
      native,
      answers,
      asking,
      lines,
      waits: () => waits,
      ask: (reason = 'close') =>
        new Promise<string>((resolve) => {
          if (waiter === null) throw new Error('the page is not waiting for a close request');
          onAnswer = resolve;
          const w = waiter;
          waiter = null;
          w({ kind: 'value', value: { id: nextId++, reason } as { id: number } });
        }),
    };
  }

  it('runs the callback when main asks, answers with what it resolved, and waits for the next question', async () => {
    const g = gate();
    const { platform } = await createElectronPlatform();
    const order: string[] = [];
    let next: 'close' | 'stay' = 'stay';
    platform.shell.onCloseRequested(async () => {
      order.push('flush started');
      await Promise.resolve();
      order.push('flush done');
      return next;
    });
    await expect(g.ask()).resolves.toBe('stay');
    expect(order).toEqual(['flush started', 'flush done']);
    await vi.waitFor(() => {
      expect(g.waits()).toBe(2);
    });
    next = 'close';
    await expect(g.ask()).resolves.toBe('close');
    expect(g.answers).toEqual([
      [1, 'stay'],
      [2, 'close'],
    ]);
  });

  it('tells the callback why the window closes, and tells main when the callback asks the user', async () => {
    const g = gate();
    const { platform } = await createElectronPlatform();
    const reasons: string[] = [];
    platform.shell.onCloseRequested(async (request) => {
      reasons.push(request.reason);
      if (request.reason === 'close') request.askingUser();
      await Promise.resolve();
      return 'close';
    });
    await expect(g.ask('close')).resolves.toBe('close');
    await vi.waitFor(() => {
      expect(g.waits()).toBe(2);
    });
    await expect(g.ask('session-end')).resolves.toBe('close');
    expect(reasons).toEqual(['close', 'session-end']);
    expect(g.asking).toEqual([1]);
  });

  it('a second registration replaces the callback without starting a second wait', async () => {
    const g = gate();
    const { platform } = await createElectronPlatform();
    platform.shell.onCloseRequested(() => Promise.resolve('stay'));
    platform.shell.onCloseRequested(() => Promise.resolve('close'));
    expect(g.waits()).toBe(1);
    await expect(g.ask()).resolves.toBe('close');
  });

  it('a callback that fails is logged and the window still closes', async () => {
    const g = gate();
    const { platform } = await createElectronPlatform();
    platform.shell.onCloseRequested(() => Promise.reject(new Error('the flush blew up')));
    await expect(g.ask()).resolves.toBe('close');
    expect(g.lines).toHaveLength(1);
    expect(g.lines[0]).toMatch(/^error the close callback failed: Error: the flush blew up/);
  });

  it('stops waiting when main answers that another wait took its place', async () => {
    const g = gate();
    const { platform } = await createElectronPlatform();
    g.native.shellCloseRequested = () => Promise.resolve({ kind: 'value', value: null });
    platform.shell.onCloseRequested(() => Promise.resolve('close'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(g.answers).toEqual([]);
  });

  it('a log line that cannot be delivered is dropped, not thrown', async () => {
    install({ appInfo: { kind: 'value', value: INFO } });
    const { platform } = await createElectronPlatform();
    const native = (globalThis as unknown as { window: { ptkNative: Record<string, unknown> } }).window.ptkNative;
    native.shellLog = () => Promise.reject(new Error('the window is closing'));
    expect(() => platform.shell.log('error', 'x')).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});
