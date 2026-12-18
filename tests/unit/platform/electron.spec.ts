import { afterEach, describe, expect, it } from 'vitest';
import { createElectronPlatform, hasElectronNative } from '../../../src/platform/electron';
import { NotImplementedInThisStage, PlatformError } from '../../../src/platform/types';
import type { ProjectHandle } from '../../../src/platform/types';
import { IPC_NAMES } from '../../../src/shared/ipc';
import type { AppInfo, IpcName, IpcReply } from '../../../src/shared/ipc';

/**
 * The Electron backend of the page, against a stand-in for `window.ptkNative`: every reply
 * envelope becomes a value or a thrown, typed error. (The real bridge is exercised by the
 * end-to-end suite.)
 */
const HANDLE = `ph_${'a'.repeat(32)}` as ProjectHandle;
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
    const viaMain = await platform.tiles.index({} as never).catch((err: unknown) => err);
    expect(viaMain).toBeInstanceOf(NotImplementedInThisStage);
    expect((viaMain as NotImplementedInThisStage).member).toBe('member of tilesIndex');
    // The two members with no channel yet say the same, without a call to main.
    expect(() => platform.sources.reader(HANDLE, 'abcdefghjkmn.pdf')).toThrow(new NotImplementedInThisStage('sources.reader'));
    expect(() => platform.shell.onCloseRequested(() => Promise.resolve('close'))).toThrow('shell.onCloseRequested is not implemented in this stage');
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
