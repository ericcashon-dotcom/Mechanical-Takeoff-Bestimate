import { describe, expect, it } from 'vitest';
import { CRASH_NOTICE, cannotOpenSentence, createSession, describeUnknown, refusalSentence } from '../../../src/app/session';
import { CURRENT_SCHEMA_VERSION } from '../../../src/core/index';
import { createBrowserPlatform } from '../../../src/platform/browser';
import { NotImplementedInThisStage, PlatformError } from '../../../src/platform/types';
import type { Platform, ProjectHandle, StartupNotice } from '../../../src/platform/types';

/**
 * The session store (what is showing and what is busy), driven through the in-memory
 * backend. No React here: the store is plain and the components only read it.
 */
function start(overrides: { startupNotice?: () => Promise<StartupNotice>; list?: Platform['library']['list'] } = {}) {
  const lines: string[] = [];
  const browser = createBrowserPlatform({ appVersion: '0.1.0', logSink: (level, message) => void lines.push(`${level} ${message}`) });
  const platform: Platform = {
    ...browser.platform,
    library: { ...browser.platform.library, ...(overrides.list ? { list: overrides.list } : {}) },
    shell: { ...browser.platform.shell, ...(overrides.startupNotice ? { startupNotice: overrides.startupNotice } : {}) },
  };
  const session = createSession({ platform, now: () => new Date('2026-12-18T10:00:00.000Z') });
  let changes = 0;
  session.subscribe(() => (changes += 1));
  return { session, platform, store: browser.store, lines, changes: () => changes };
}

describe('start-up', () => {
  it('shows "starting", then Home with the list, and is idle afterwards', async () => {
    const { session, changes } = start();
    expect(session.getState()).toMatchObject({ screen: { kind: 'starting' }, projects: { state: 'loading' }, busy: 0, notices: [], error: null });
    const starting = session.start();
    expect(session.getState().busy).toBe(1);
    await starting;
    expect(session.getState()).toMatchObject({ screen: { kind: 'home' }, projects: { state: 'ready', projects: [] }, busy: 0 });
    expect(changes()).toBeGreaterThan(0);
  });

  it('says once, in a notice that stays, that the window was reopened after a problem', async () => {
    const { session } = start({ startupNotice: () => Promise.resolve({ kind: 'window-reopened' }) });
    await session.start();
    expect(session.getState().notices).toEqual([{ id: 1, kind: 'info', text: CRASH_NOTICE, sticky: true }]);
    session.dismissNotice(1);
    expect(session.getState().notices).toEqual([]);
  });

  it('still reaches Home when the listing fails, and Retry lists again', async () => {
    let fail = true;
    const { session, lines } = start({ list: () => (fail ? Promise.reject(new PlatformError('failed', 'The program hit a problem (EACCES). The log file has the details.')) : Promise.resolve([])) });
    await session.start();
    expect(session.getState()).toMatchObject({ screen: { kind: 'home' }, projects: { state: 'failed', message: 'The program hit a problem (EACCES). The log file has the details.' }, busy: 0 });
    expect(lines).toEqual(['error library.list failed: The program hit a problem (EACCES). The log file has the details.']);
    fail = false;
    await session.refreshProjects();
    expect(session.getState().projects).toEqual({ state: 'ready', projects: [] });
  });
});

describe('projects', () => {
  it('creates a project and shows its workspace; back shows the list with it', async () => {
    const { session } = start();
    await session.start();
    await expect(session.createProject({ name: 'North Wing', jobNumber: 'J-1' })).resolves.toBe(true);
    const screen = session.getState().screen;
    expect(screen.kind === 'workspace' && screen.file.doc.info).toMatchObject({ name: 'North Wing', jobNumber: 'J-1' });
    await session.backToProjects();
    const { projects } = session.getState();
    expect(session.getState().screen).toEqual({ kind: 'home' });
    expect(projects.state === 'ready' && projects.projects.map((p) => p.name)).toEqual(['North Wing']);

    const handle = projects.state === 'ready' ? projects.projects[0]?.handle : undefined;
    await expect(session.openProject(handle!)).resolves.toBe(true);
    expect(session.getState().screen.kind).toBe('workspace');
    expect(session.getState().busy).toBe(0);
  });

  it('a project that cannot be opened stays closed: one error notice with the reason, Home stays', async () => {
    const { session, store } = start();
    await session.start();
    await session.createProject({ name: 'Template', jobNumber: '' });
    const good = JSON.parse(store.readText('Template') ?? '') as object;
    store.writeText('Damaged', 'x');
    store.writeText('Newer', JSON.stringify({ ...good, schemaVersion: CURRENT_SCHEMA_VERSION + 1 }));
    await session.backToProjects();
    const { projects } = session.getState();
    const byFolder = (name: string): ProjectHandle => (projects.state === 'ready' ? projects.projects.find((p) => p.folderName === name)?.handle : undefined)!;

    await expect(session.openProject(byFolder('Damaged'))).resolves.toBe(false);
    await expect(session.openProject(byFolder('Newer'))).resolves.toBe(false);
    expect(session.getState().screen).toEqual({ kind: 'home' });
    expect(session.getState().error).toBeNull();
    expect(session.getState().notices.map((n) => [n.kind, n.sticky, n.text])).toEqual([
      ['error', true, 'This project cannot be opened: the project file is damaged and cannot be read. Nothing has been deleted.'],
      ['error', true, 'This project was saved by a newer version of Pipe Takeoff. This is 0.1.0. Install the newer version to open it.'],
    ]);
    expect(store.readText('Damaged')).toBe('x');
  });

  it('an unexpected error is logged and shown, never swallowed', async () => {
    const { session, lines } = start();
    await session.start();
    await expect(session.openProject('not a handle' as ProjectHandle)).resolves.toBe(false);
    const { error } = session.getState();
    expect(error?.message).toBe('the project handle is not in the form main issues');
    expect(error?.details).toContain('Pipe Takeoff 0.1.0 (browser)');
    expect(error?.details).toContain('When: 2026-12-18T10:00:00.000Z');
    expect(error?.details).toContain('Where: opening a project');
    expect(error?.details).toContain('Message: the project handle is not in the form main issues [refused]');
    expect(lines.some((line) => line.startsWith('error opening a project: the project handle is not in the form main issues [refused]'))).toBe(true);
    session.dismissError();
    expect(session.getState().error).toBeNull();
    expect(session.getState().busy).toBe(0);

    await expect(session.createProject({ name: '  ', jobNumber: '' })).resolves.toBe(false);
    expect(session.getState().error?.details).toContain('Where: creating a project');
  });
});

describe('notices and errors', () => {
  it('an info notice goes by itself, an error notice stays; each has its own id', () => {
    const { session } = start();
    const a = session.notify('Saved');
    const b = session.notify('Not saved', { kind: 'error' });
    const c = session.notify('Keep', { sticky: true });
    expect(session.getState().notices).toEqual([
      { id: a, kind: 'info', text: 'Saved', sticky: false },
      { id: b, kind: 'error', text: 'Not saved', sticky: true },
      { id: c, kind: 'info', text: 'Keep', sticky: true },
    ]);
    session.dismissNotice(b);
    session.dismissNotice(999);
    expect(session.getState().notices.map((n) => n.id)).toEqual([a, c]);
  });

  it('names a part that is not built yet in plain words', () => {
    const { session } = start();
    session.reportError(new NotImplementedInThisStage('tiles.write'), 'writing a tile');
    expect(session.getState().error?.message).toBe('This part of the program is not built yet (tiles.write).');
    expect(session.getState().error?.details).toContain('tiles.write is not implemented in this stage [not-implemented]');
  });

  it('describes whatever was thrown', () => {
    expect(describeUnknown(new Error('boom'))).toMatchObject({ message: 'boom' });
    expect(describeUnknown(new TypeError(''))).toMatchObject({ message: 'TypeError' });
    expect(describeUnknown('text')).toEqual({ message: 'text', stack: null });
    expect(describeUnknown({ a: 1 })).toEqual({ message: '{"a":1}', stack: null });
    expect(describeUnknown(undefined)).toEqual({ message: 'undefined', stack: null });
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(describeUnknown(loop).message).toBe('[object Object]');
  });

  it('the screen of shared controls is reachable', () => {
    const { session } = start();
    session.showControls();
    expect(session.getState().screen).toEqual({ kind: 'controls' });
  });
});

describe('the sentences for a refused project (section 7, Opening)', () => {
  it('are exact', () => {
    expect(refusalSentence({ ok: false, status: 'unreadable', problem: 'the project file is missing' }, '0.1.0')).toBe('This project cannot be opened: the project file is missing. Nothing has been deleted.');
    expect(refusalSentence({ ok: false, status: 'newer-version', problem: 'x', writtenBy: '0.3.0' }, '0.1.0')).toBe('This project was saved by Pipe Takeoff 0.3.0. This is 0.1.0. Install that version or newer to open it.');
    expect(refusalSentence({ ok: false, status: 'in-use', problem: 'Windows reported EBUSY' }, '0.1.0')).toBe('The project file is in use by another program: Windows reported EBUSY. Try again.');
    const base = { handle: `ph_${'a'.repeat(32)}` as ProjectHandle, folderName: 'Job', status: 'cannot-open' as const };
    expect(cannotOpenSentence({ ...base, problem: 'the file is not a Pipe Takeoff project' }, '0.1.0')).toBe('This project cannot be opened: the file is not a Pipe Takeoff project. Nothing has been deleted.');
    expect(cannotOpenSentence({ ...base, problem: 'x', writtenBy: '0.3.0' }, '0.1.0')).toBe('This project was saved by Pipe Takeoff 0.3.0. This is 0.1.0. Install that version or newer to open it.');
    expect(cannotOpenSentence(base, '0.1.0')).toBe('This project cannot be opened: the reason is not known. Nothing has been deleted.');
  });
});
