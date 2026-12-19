import { describe, expect, it } from 'vitest';
import { createSession } from '../../../src/app/session';
import type { SessionStore } from '../../../src/app/session';
import { createStandInImporter, standInSheetName } from '../../../src/app/standInImporter';
import type { StandInScript } from '../../../src/app/standInImporter';
import type { CanvasPort, WorkspaceSession } from '../../../src/app/workspace';
import { createBrowserPlatform } from '../../../src/platform/browser';
import type { BrowserStore } from '../../../src/platform/browser';
import type { Platform } from '../../../src/platform/types';

/**
 * The app session and the workspace session together: a project that opens gets a
 * workspace session, the canvas is connected to it through the connector, "Add files…"
 * shows its progress there, and a file that is not added gets its notice. The import is the
 * test-only stand-in (src/app/standInImporter.ts), which is itself checked here because the
 * end-to-end tests of the screens rely on it.
 */
function pdf(seed: number): File {
  const bytes = new Uint8Array(2000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + seed) % 256;
  bytes.set(new TextEncoder().encode('%PDF-1.7\n'));
  return new File([bytes], 'x.pdf');
}
const named = (name: string, seed = 1): File => new File([pdf(seed)], name);
const png = (name: string): File => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])], name);

interface Rig {
  session: SessionStore;
  platform: Platform;
  store: BrowserStore;
  picks: File[];
  workspace(): WorkspaceSession;
}

function start(): Rig {
  const self = { picks: [] as File[] } as Rig;
  const browser = createBrowserPlatform({ appVersion: '0.1.0', logSink: () => undefined, pickFiles: () => Promise.resolve(self.picks) });
  const session = createSession({ platform: browser.platform, saveDebounceMs: 1, saveMaxWaitMs: 5, saveOnCloseTimeoutMs: 2000 });
  return Object.assign(self, {
    session,
    platform: browser.platform,
    store: browser.store,
    workspace(): WorkspaceSession {
      const { screen } = session.getState();
      if (screen.kind !== 'workspace') throw new Error('no project is open');
      return screen.workspace;
    },
  });
}

function standIn(rig: Rig, script: StandInScript) {
  const importer = createStandInImporter(rig.platform, script, { now: () => new Date('2026-12-18T10:00:00.000Z'), thumbnail: () => Promise.resolve(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]).buffer) });
  rig.session.setImporter(importer);
  return importer;
}

describe('a project that opens gets a workspace session', () => {
  it('the screens of a new project: no sheet, no hint, saved', async () => {
    const rig = start();
    await rig.session.start();
    expect(await rig.session.createProject({ name: 'North Wing', jobNumber: '24-117' })).toBe(true);
    const state = rig.workspace().getState();
    expect(state.doc.info.name).toBe('North Wing');
    expect(state).toMatchObject({ currentSheetId: null, hint: '', save: { kind: 'saved' }, importing: null, calibrating: null });
    expect(rig.workspace().project).toBe((rig.session.getState().screen as { project: unknown }).project);
  });

  it('the canvas is connected when a project opens and taken down when it is left', async () => {
    const rig = start();
    const seen: string[] = [];
    const port: CanvasPort = { hostChanged: () => undefined, sheetChanged: () => undefined, documentChanged: () => undefined, toolChanged: () => undefined, cancelTool: () => undefined, toolKeyDown: () => false };
    rig.session.setCanvasConnector((workspace) => {
      seen.push(`connect:${workspace.getState().doc.info.name}`);
      const detach = workspace.attachCanvas(port);
      return () => {
        seen.push(`disconnect:${workspace.getState().doc.info.name}`);
        detach();
      };
    });
    await rig.session.start();
    await rig.session.createProject({ name: 'One', jobNumber: '' });
    expect(seen).toEqual(['connect:One']);
    await rig.session.backToProjects();
    expect(seen).toEqual(['connect:One', 'disconnect:One']);

    // A connector set while a project is open connects that project at once.
    await rig.session.createProject({ name: 'Two', jobNumber: '' });
    expect(seen).toEqual(['connect:One', 'disconnect:One', 'connect:Two']);
    rig.session.setCanvasConnector(() => {
      seen.push('second connector');
      return () => seen.push('second gone');
    });
    expect(seen.slice(3)).toEqual(['disconnect:Two', 'second connector']);
    rig.session.setCanvasConnector(null);
    expect(seen.slice(5)).toEqual(['second gone']);
  });

  it('a connector that throws is reported, and the project still opens', async () => {
    const rig = start();
    rig.session.setCanvasConnector(() => {
      throw new Error('the engine could not start');
    });
    await rig.session.start();
    expect(await rig.session.createProject({ name: 'Opens', jobNumber: '' })).toBe(true);
    expect(rig.session.getState().screen.kind).toBe('workspace');
    expect(rig.session.getState().error?.message).toBe('the engine could not start');
  });
});

describe('"Add files…" as the workspace screens see it', () => {
  it('a file of several pages becomes one sheet per page, named by the rule of 8.9; the first is shown', async () => {
    const rig = start();
    await rig.session.start();
    await rig.session.createProject({ name: 'Bid', jobNumber: '' });
    standIn(rig, { pages: { 'Bid Set.pdf': 3 }, thumbnails: true });
    rig.picks = [named('Bid Set.pdf'), named('Detail.pdf', 2)];
    await rig.session.addFiles();

    const state = rig.workspace().getState();
    expect(state.doc.sheetOrder.map((id) => state.doc.sheets[id]?.name)).toEqual(['Bid Set p. 1', 'Bid Set p. 2', 'Bid Set p. 3', 'Detail']);
    expect(state.currentSheetId).toBe(state.doc.sheetOrder[0]);
    expect(state.tool).toBe('calibrate');
    expect(state.importing).toBeNull();
    expect(rig.session.getState().notices.map((n) => n.text)).toEqual(['4 sheets added.']);
    // Each file is its own undo step.
    expect(rig.workspace().undo()).toBe(true);
    expect(rig.workspace().getState().doc.sheetOrder).toHaveLength(3);
    // The thumbnails that were written are on the "disk" under their sheets' ids.
    const folder = rig.store.folderNames()[0] ?? '';
    expect(rig.store.thumbIds(folder)).toHaveLength(4);
    expect(standInSheetName('Plan M-101.PDF', 1, 1)).toBe('Plan M-101');
    expect(standInSheetName('.pdf', 2, 5)).toBe('.pdf p. 2');
  });

  it('the progress line is in the workspace state page by page, and gone when the batch ends', async () => {
    const rig = start();
    await rig.session.start();
    await rig.session.createProject({ name: 'Progress', jobNumber: '' });
    const importer = standIn(rig, { pages: { 'Bid Set.pdf': 2 }, hold: true });
    rig.picks = [named('Bid Set.pdf')];
    const seen: string[] = [];
    const workspace = rig.workspace();
    const waitFor = (page: number): Promise<void> =>
      new Promise<void>((resolve) => {
        const check = (): void => {
          if (workspace.getState().importing?.page === page && importer.waiting()) {
            off();
            resolve();
          }
        };
        const off = workspace.subscribe(check);
        check();
      });
    workspace.subscribe(() => {
      const p = workspace.getState().importing;
      const line = p === null ? 'none' : `${p.fileName}:${String(p.page)}/${String(p.pageCount)}`;
      if (seen[seen.length - 1] !== line) seen.push(line);
    });

    const adding = rig.session.addFiles();
    await waitFor(1);
    expect(rig.session.getState().importing).toEqual(workspace.getState().importing);
    importer.release();
    await waitFor(2);
    importer.release();
    await adding;
    expect(seen).toEqual(['Bid Set.pdf:0/null', 'Bid Set.pdf:1/2', 'Bid Set.pdf:2/2', 'none']);
    expect(workspace.getState().doc.sheetOrder).toHaveLength(2);
  });

  it('a file that is not added says why in a notice that stays, and the other files are added', async () => {
    const rig = start();
    await rig.session.start();
    await rig.session.createProject({ name: 'Mixed', jobNumber: '' });
    standIn(rig, { refuse: { 'locked.pdf': { outcome: 'password', message: 'PasswordException' }, 'odd.pdf': { outcome: 'failed', message: 'the page tree is a loop' } } });
    rig.picks = [named('locked.pdf'), png('scan.png'), named('good.pdf', 3), named('odd.pdf', 4)];
    await rig.session.addFiles();

    const notices = rig.session.getState().notices;
    expect(notices.map((n) => [n.kind, n.sticky, n.text])).toEqual([
      ['error', true, 'locked.pdf: This PDF is locked with a password. Open it in your PDF program, save a copy without the password, and add that copy.'],
      ['error', true, 'scan.png: This version can only add PDF files.'],
      ['error', true, 'odd.pdf: This file could not be added: the page tree is a loop.'],
      ['info', false, '1 sheet added.'],
    ]);
    const state = rig.workspace().getState();
    expect(state.doc.sheetOrder.map((id) => state.doc.sheets[id]?.name)).toEqual(['good']);
    // The copies of the files that were not added are gone; the one that was added is there.
    const folder = rig.store.folderNames()[0] ?? '';
    expect(rig.store.sourceNames(folder)).toEqual(Object.values(state.doc.sources).map((s) => s.file));
  });

  it('a notice can carry a link, and the session keeps it', () => {
    const rig = start();
    let ran = 0;
    const id = rig.session.notify('Scale set.', { sticky: true, action: { label: 'Undo', run: () => (ran += 1) } });
    const notice = rig.session.getState().notices.find((n) => n.id === id);
    expect(notice).toMatchObject({ kind: 'info', sticky: true, action: { label: 'Undo' } });
    notice?.action?.run();
    expect(ran).toBe(1);
    expect(rig.session.getState().notices[0]).not.toHaveProperty('nothing');
    rig.session.dismissNotice(id);
    expect(rig.session.getState().notices).toEqual([]);
  });
});
