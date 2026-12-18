import { describe, expect, it } from 'vitest';
import { NotImplementedInThisStage, Refused } from '../../../src/main/errors';
import { MAX_THUMB_BYTES, MAX_TILE_BYTES, answer, createHandlers, registerIpcHandlers } from '../../../src/main/ipcHandlers';
import type { IpcDeps } from '../../../src/main/ipcHandlers';
import type { Library } from '../../../src/main/library';
import type { Logger } from '../../../src/main/log';
import { IPC, IPC_NAMES, memberOf } from '../../../src/shared/ipc';
import type { AppInfo, IpcName, IpcReply, ProjectHandle, StartupNotice } from '../../../src/shared/ipc';

/**
 * The dispatch of every call from the page (docs/ARCHITECTURE.md section 12): who may call,
 * the run-time check of every argument before anything else happens, and the envelope that
 * comes back. Electron is not started: `registerIpcHandlers` is given a fake `ipcMain`.
 */
const HANDLE = `ph_${'a'.repeat(32)}` as ProjectHandle;
const ID = 'abcdefghjkmn';
const SET = { projectId: ID, sheetId: ID, recipeId: '0123456789abcdef' };
const TILE = { set: SET, name: '0/0_0.webp' };
const PICKED = { token: `pf_${'b'.repeat(32)}`, name: 'a.pdf', byteLength: 10 };
const APP_INFO: AppInfo = { appVersion: '0.1.0', testMode: false, packaged: true, logLocation: 'somewhere/main.log', versions: { electron: '45.8.1', chrome: '156', node: '24' } };

interface Rig {
  invoke(name: IpcName, ...args: unknown[]): Promise<IpcReply<unknown>>;
  invokeFrom(sender: string, name: IpcName, ...args: unknown[]): Promise<IpcReply<unknown>>;
  readonly libraryCalls: unknown[][];
  readonly lines: string[];
  readonly channels: string[];
  notice: StartupNotice;
}

function rig(libraryOverrides: Partial<Library> = {}): Rig {
  const libraryCalls: unknown[][] = [];
  const lines: string[] = [];
  const log: Logger = {
    log: (level, source, message) => void lines.push(`${level} ${source} ${message}`),
    debug: (m) => void lines.push(`debug ${m}`),
    info: (m) => void lines.push(`info ${m}`),
    warn: (m) => void lines.push(`warn ${m}`),
    error: (m) => void lines.push(`error ${m}`),
    file: '',
  };
  const library: Library = {
    list: (...args: unknown[]) => {
      libraryCalls.push(['list', ...args]);
      return Promise.resolve([]);
    },
    create: (...args: unknown[]) => {
      libraryCalls.push(['create', ...args]);
      return Promise.resolve(HANDLE);
    },
    load: (...args: unknown[]) => {
      libraryCalls.push(['load', ...args]);
      return Promise.resolve({ ok: false, status: 'unreadable', problem: 'the project file is missing' } as const);
    },
    save: (...args: unknown[]) => {
      libraryCalls.push(['save', ...args]);
      return Promise.resolve({ ok: true } as const);
    },
    ...libraryOverrides,
  };
  const self: Rig = {
    libraryCalls,
    lines,
    channels: [],
    notice: null,
    invoke: (name, ...args) => self.invokeFrom('app', name, ...args),
    invokeFrom: (sender, name, ...args) => {
      const listener = listeners.get(IPC[name]);
      if (!listener) throw new Error(`no handler registered for ${name}`);
      return listener({ sender }, ...args) as Promise<IpcReply<unknown>>;
    },
  };
  const deps: IpcDeps = {
    appInfo: APP_INFO,
    library,
    log,
    takeStartupNotice: () => {
      const notice = self.notice;
      self.notice = null;
      return notice;
    },
  };
  const listeners = new Map<string, (event: { sender: string }, ...args: unknown[]) => unknown>();
  registerIpcHandlers<{ sender: string }>(
    {
      handle: (channel, listener) => {
        if (listeners.has(channel)) throw new Error(`channel registered twice: ${channel}`);
        listeners.set(channel, listener);
        self.channels.push(channel);
      },
    },
    createHandlers(deps),
    (event) => event.sender === 'app',
    log,
  );
  return self;
}

/** One good argument list per call, so that each call can be made wrong in one place at a time. */
const GOOD: Readonly<Record<IpcName, unknown[]>> = {
  appInfo: [],
  libraryList: [],
  libraryCreate: [{ name: 'Job', jobNumber: '' }],
  libraryReveal: [HANDLE],
  libraryLocation: [],
  projectLoad: [HANDLE],
  projectSave: [HANDLE, { format: 'x' }],
  sourcesPick: ['files'],
  sourcesFromDrop: [[]],
  sourcesAdd: [HANDLE, PICKED, ID],
  sourcesDiscard: [HANDLE, `${ID}.pdf`],
  sourcesHash: [HANDLE, `${ID}.pdf`],
  tilesIndex: [SET],
  tilesRead: [TILE],
  tilesWrite: [TILE, new ArrayBuffer(8)],
  tilesClear: [SET],
  tilesRetain: [SET],
  tilesRelease: [SET],
  thumbsRead: [HANDLE, ID],
  thumbsWrite: [HANDLE, ID, new ArrayBuffer(8)],
  shellStartupNotice: [],
  shellLog: ['info', 'hello'],
};

const BUILT: readonly IpcName[] = ['appInfo', 'libraryList', 'libraryCreate', 'projectLoad', 'projectSave', 'shellStartupNotice', 'shellLog'];

describe('registration', () => {
  it('registers every call of the contract exactly once', () => {
    expect(rig().channels.sort()).toEqual(IPC_NAMES.map((name) => IPC[name]).sort());
  });
});

describe('who may call', () => {
  it.each(IPC_NAMES)('%s: a call from anything but the program’s own page is refused before its arguments are looked at', async (name) => {
    const r = rig();
    // An argument that throws when it is read: proof that it was not looked at.
    const trap = new Proxy(
      {},
      {
        get: () => {
          throw new Error('the argument was read');
        },
        ownKeys: () => {
          throw new Error('the argument was read');
        },
        getPrototypeOf: () => {
          throw new Error('the argument was read');
        },
      },
    );
    const reply = await r.invokeFrom('a frame from somewhere else', name, trap, trap, trap);
    expect(reply).toEqual({ kind: 'error', error: { code: 'refused', message: 'Refused: the call did not come from the program’s own page.' } });
    expect(r.libraryCalls).toEqual([]);
    expect(r.lines).toEqual([`warn refused ${memberOf(name)}: the call did not come from the program's own page`]);
  });
});

describe('the calls built in this stage', () => {
  it('appInfo returns what main was started with', async () => {
    await expect(rig().invoke('appInfo')).resolves.toEqual({ kind: 'value', value: APP_INFO });
  });

  it('library.list, library.create, project.load and project.save reach the library with checked arguments', async () => {
    const r = rig();
    await expect(r.invoke('libraryList')).resolves.toEqual({ kind: 'value', value: [] });
    await expect(r.invoke('libraryCreate', { name: 'Job', jobNumber: 'J-1' })).resolves.toEqual({ kind: 'value', value: HANDLE });
    await expect(r.invoke('projectLoad', HANDLE)).resolves.toEqual({ kind: 'value', value: { ok: false, status: 'unreadable', problem: 'the project file is missing' } });
    const file = { format: 'anything: the core checks the content inside library.save' };
    await expect(r.invoke('projectSave', HANDLE, file)).resolves.toEqual({ kind: 'value', value: { ok: true } });
    expect(r.libraryCalls).toEqual([['list'], ['create', { name: 'Job', jobNumber: 'J-1' }], ['load', HANDLE], ['save', HANDLE, file]]);
    expect(r.lines).toEqual([]);
  });

  it('shell.startupNotice hands the notice over once', async () => {
    const r = rig();
    r.notice = { kind: 'window-reopened' };
    await expect(r.invoke('shellStartupNotice')).resolves.toEqual({ kind: 'value', value: { kind: 'window-reopened' } });
    await expect(r.invoke('shellStartupNotice')).resolves.toEqual({ kind: 'value', value: null });
  });

  it('shell.log writes a line marked as coming from the page', async () => {
    const r = rig();
    await expect(r.invoke('shellLog', 'error', 'something\nbroke')).resolves.toEqual({ kind: 'value', value: undefined });
    expect(r.lines).toEqual(['error page something\nbroke']); // the logger itself makes it one line
  });
});

describe('every member built in a later stage', () => {
  const later = IPC_NAMES.filter((name) => !BUILT.includes(name));

  it('is the rest of the contract', () => {
    expect(later.map(memberOf).sort()).toEqual(
      [
        'library.location',
        'library.reveal',
        'sources.add',
        'sources.discard',
        'sources.fromDrop',
        'sources.hash',
        'sources.pick',
        'thumbs.read',
        'thumbs.write',
        'tiles.clear',
        'tiles.index',
        'tiles.read',
        'tiles.release',
        'tiles.retain',
        'tiles.write',
      ].sort(),
    );
  });

  it.each(later)('%s answers with one clearly named error that names the member', async (name) => {
    const r = rig();
    const reply = await r.invoke(name, ...GOOD[name]);
    expect(reply).toEqual({ kind: 'error', error: { code: 'not-implemented', message: `${memberOf(name)} is not implemented in this stage`, member: memberOf(name) } });
    expect(r.libraryCalls).toEqual([]);
  });

  it('library.reveal may be called without a handle', async () => {
    const reply = await rig().invoke('libraryReveal');
    expect(reply).toMatchObject({ kind: 'error', error: { code: 'not-implemented', member: 'library.reveal' } });
  });
});

describe('run-time checks (rule 8): a wrong call is refused, logged, and reaches nothing', () => {
  it.each(IPC_NAMES)('%s refuses a wrong number of arguments', async (name) => {
    const r = rig();
    const tooMany = await r.invoke(name, ...GOOD[name], 'one too many');
    expect(tooMany, 'one too many').toMatchObject({ kind: 'error', error: { code: 'refused' } });
    if (GOOD[name].length > 0 && name !== 'libraryReveal') {
      const tooFew = await r.invoke(name, ...GOOD[name].slice(0, -1));
      expect(tooFew, 'one too few').toMatchObject({ kind: 'error', error: { code: 'refused' } });
    }
    expect(r.libraryCalls).toEqual([]);
    expect(r.lines.every((line) => line.startsWith(`warn refused ${memberOf(name)}: expected `))).toBe(true);
  });

  /** For each call and each argument position, values that must be refused. */
  const PATH = 'C:\\Users\\someone\\Documents\\Pipe Takeoff\\Projects\\Job';
  const BAD_HANDLES = [PATH, '/home/someone/Job', '../Job', 'Job', `ph_${'A'.repeat(32)}`, `${HANDLE}/..`, '', null, undefined, 7, {}, [HANDLE]];
  const BAD_IDS = ['..', '../../x', 'CON', `${ID}.png`, `${ID}/x`, '', null, 5, {}];
  const BAD_SETS = [{ ...SET, projectId: '..' }, { ...SET, recipeId: '../../../../../x' }, { ...SET, extra: 1 }, PATH, null, []];
  const BAD_TILES = [{ set: SET, name: '../../x.webp' }, { set: SET, name: PATH }, { set: SET, name: '0/0_0.exe' }, { set: { ...SET, sheetId: '..' }, name: '0/0_0.webp' }, { name: '0/0_0.webp' }, PATH, null];
  const BAD_SOURCES = [`../${ID}.pdf`, PATH, `${ID}.exe`, 'project.json', `sources/${ID}.pdf`, '', null, 5];
  const BAD_BYTES = ['bytes', new Uint8Array(8), [1, 2, 3], { byteLength: 8 }, null];
  const cases: [IpcName, number, unknown[]][] = [
    ['libraryCreate', 0, [{ name: '', jobNumber: '' }, { name: 'x' }, { name: 'x', jobNumber: '', folder: PATH }, 'x', null, [{ name: 'x', jobNumber: '' }]]],
    ['libraryReveal', 0, BAD_HANDLES.filter((v) => v !== undefined)],
    ['projectLoad', 0, BAD_HANDLES],
    ['projectSave', 0, BAD_HANDLES],
    ['projectSave', 1, ['{"format":"x"}', null, undefined, 5, [], new Map()]],
    ['sourcesPick', 0, ['file', PATH, null, {}]],
    ['sourcesFromDrop', 0, [PATH, [PATH, 5], null, {}]],
    ['sourcesAdd', 0, BAD_HANDLES],
    ['sourcesAdd', 1, [{ ...PICKED, token: PATH }, { ...PICKED, path: PATH }, PATH, null]],
    ['sourcesAdd', 2, BAD_IDS],
    ['sourcesDiscard', 0, BAD_HANDLES],
    ['sourcesDiscard', 1, BAD_SOURCES],
    ['sourcesHash', 0, BAD_HANDLES],
    ['sourcesHash', 1, BAD_SOURCES],
    ['tilesIndex', 0, BAD_SETS],
    ['tilesRead', 0, BAD_TILES],
    ['tilesWrite', 0, BAD_TILES],
    ['tilesWrite', 1, [...BAD_BYTES, new ArrayBuffer(MAX_TILE_BYTES + 1)]],
    ['tilesClear', 0, BAD_SETS],
    ['tilesRetain', 0, BAD_SETS],
    ['tilesRelease', 0, BAD_SETS],
    ['thumbsRead', 0, BAD_HANDLES],
    ['thumbsRead', 1, BAD_IDS],
    ['thumbsWrite', 0, BAD_HANDLES],
    ['thumbsWrite', 1, BAD_IDS],
    ['thumbsWrite', 2, [...BAD_BYTES, new ArrayBuffer(MAX_THUMB_BYTES + 1)]],
    ['shellLog', 0, ['fatal', 'INFO', null, 5]],
    ['shellLog', 1, [null, 5, {}, ['x']]],
  ];

  it.each(cases)('%s refuses a wrong argument %i', async (name, position, badValues) => {
    for (const bad of badValues) {
      const r = rig();
      const args = [...GOOD[name]];
      args[position] = bad;
      const reply = await r.invoke(name, ...args);
      const shown = `${memberOf(name)} argument ${String(position)}: ${typeof bad} ${JSON.stringify(bad) ?? 'undefined'}`;
      expect(reply, shown).toMatchObject({ kind: 'error', error: { code: 'refused' } });
      expect(reply.kind === 'error' && reply.error.message, shown).toMatch(/^Refused: .+\.$/);
      // Refused before the library (and so the file system) is reached, and logged once.
      expect(r.libraryCalls, shown).toEqual([]);
      expect(r.lines, shown).toHaveLength(1);
      expect(r.lines[0], shown).toMatch(new RegExp(`^warn refused ${memberOf(name).replace('.', '\\.')}: `));
      // What the page sent is never echoed into the log or the reply.
      expect(JSON.stringify([reply, r.lines]), shown).not.toContain('someone');
    }
  });

  it('accepts the largest tile and thumbnail the caps allow', async () => {
    const r = rig();
    await expect(r.invoke('tilesWrite', TILE, new ArrayBuffer(MAX_TILE_BYTES))).resolves.toMatchObject({ error: { code: 'not-implemented' } });
    await expect(r.invoke('thumbsWrite', HANDLE, ID, new ArrayBuffer(MAX_THUMB_BYTES))).resolves.toMatchObject({ error: { code: 'not-implemented' } });
  });

  it('covers every call that takes an argument', () => {
    const covered = new Set(cases.map(([name, position]) => `${name}:${String(position)}`));
    for (const name of IPC_NAMES) for (let i = 0; i < GOOD[name].length; i++) expect(covered, `${name} argument ${String(i)}`).toContain(`${name}:${String(i)}`);
  });
});

describe('the envelope', () => {
  const log = (lines: string[]): Logger => ({ log: () => undefined, debug: () => undefined, info: () => undefined, warn: (m) => void lines.push(`warn ${m}`), error: (m) => void lines.push(`error ${m}`), file: '' });

  it('never rejects: a rule broken inside the library comes back as refused', async () => {
    const r = rig({ save: () => Promise.reject(new Refused('the project was not created or opened in this run of the program, so it is not saved over')) });
    const reply = await r.invoke('projectSave', HANDLE, {});
    expect(reply).toEqual({ kind: 'error', error: { code: 'refused', message: 'Refused: the project was not created or opened in this run of the program, so it is not saved over.' } });
  });

  it('an unexpected failure is logged with its detail, and the page gets no path', async () => {
    const lines: string[] = [];
    const secret = 'C:\\Users\\someone\\Documents\\Pipe Takeoff\\Projects';
    const failing = (): never => {
      throw Object.assign(new Error(`EACCES: permission denied, scandir '${secret}'`), { code: 'EACCES' });
    };
    const reply = await answer('libraryList', failing, [], log(lines));
    expect(reply).toEqual({ kind: 'error', error: { code: 'failed', message: 'The program hit a problem (EACCES). The log file has the details.' } });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('error library.list failed: ');
    expect(lines[0]).toContain(secret);

    const plain = await answer(
      'libraryList',
      () => {
        throw new TypeError(`cannot read ${secret}`);
      },
      [],
      log(lines),
    );
    expect(plain).toEqual({ kind: 'error', error: { code: 'failed', message: 'The program hit a problem. The log file has the details.' } });
    const odd = await answer(
      'libraryList',
      () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- on purpose: something that is not an Error
        throw null;
      },
      [],
      log(lines),
    );
    expect(odd).toMatchObject({ kind: 'error', error: { code: 'failed' } });
  });

  it('a later-stage member is not logged as a problem', async () => {
    const lines: string[] = [];
    const reply = await answer(
      'tilesIndex',
      () => {
        throw new NotImplementedInThisStage('tiles.index');
      },
      [],
      log(lines),
    );
    expect(reply).toEqual({ kind: 'error', error: { code: 'not-implemented', message: 'tiles.index is not implemented in this stage', member: 'tiles.index' } });
    expect(lines).toEqual([]);
  });
});
