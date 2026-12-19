import { describe, expect, it } from 'vitest';
import { createCopyOnlyImporter } from '../../../src/app/importer';
import type { FileImporter, FileImportOutcome, ImportProgress } from '../../../src/app/importer';
import { createSession, notSavedSentence, sheetsAddedSentence } from '../../../src/app/session';
import type { SessionState, SessionStore } from '../../../src/app/session';
import { parseProjectFile, updateProjectInfo } from '../../../src/core/index';
import type { ImportSheetsArgs, ProjectDoc } from '../../../src/core/index';
import { createBrowserPlatform } from '../../../src/platform/browser';
import type { BrowserStore } from '../../../src/platform/browser';
import type { Platform, SaveResult } from '../../../src/platform/types';

/**
 * The session with a project open: the document store, saving through the platform, "Add
 * files…" through the import seam, and what happens to unsaved work when the project is
 * left or the window closes. Driven through the in-memory backend.
 */
const ID = 'abcdefghjkmn';

function pdf(size: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (i * 31 + 7) % 256;
  out.set(new TextEncoder().encode('%PDF-1.7\n'));
  return out;
}

interface Rig {
  session: SessionStore;
  platform: Platform;
  store: BrowserStore;
  lines: string[];
  /** What the next Add files dialog returns; `dialogs` counts how often it opened. */
  picks: File[];
  dialogs: number;
  /** When set, saves answer with this instead of being written. */
  saveAnswer: SaveResult | Error | null;
  saveCalls: number;
  /** Resolves when the session next matches. */
  until(predicate: (state: SessionState) => boolean): Promise<void>;
  doc(): ProjectDoc;
  onDisk(folder: string): ProjectDoc;
}

function start(options: { importer?: FileImporter } = {}): Rig {
  const lines: string[] = [];
  const self = { picks: [] as File[], dialogs: 0, saveAnswer: null as SaveResult | Error | null, saveCalls: 0 } as Rig;
  const browser = createBrowserPlatform({
    appVersion: '0.1.0',
    logSink: (level, message) => void lines.push(`${level} ${message}`),
    pickFiles: () => {
      self.dialogs += 1;
      return Promise.resolve(self.picks);
    },
  });
  const platform: Platform = {
    ...browser.platform,
    project: {
      ...browser.platform.project,
      save: (handle, file) => {
        self.saveCalls += 1;
        if (self.saveAnswer instanceof Error) return Promise.reject(self.saveAnswer);
        if (self.saveAnswer !== null) return Promise.resolve(self.saveAnswer);
        return browser.platform.project.save(handle, file);
      },
    },
  };
  const session = createSession({ platform, saveDebounceMs: 1, saveMaxWaitMs: 5, saveOnCloseTimeoutMs: 2000, ...(options.importer ? { importer: options.importer } : {}) });
  return Object.assign(self, {
    session,
    platform,
    store: browser.store,
    lines,
    until: (predicate: (state: SessionState) => boolean) =>
      new Promise<void>((resolve) => {
        if (predicate(session.getState())) {
          resolve();
          return;
        }
        const off = session.subscribe(() => {
          if (!predicate(session.getState())) return;
          off();
          resolve();
        });
      }),
    doc: () => {
      const { screen } = session.getState();
      if (screen.kind !== 'workspace') throw new Error('no project is open');
      return screen.project.store.getState();
    },
    onDisk: (folder: string) => {
      const parsed = parseProjectFile(browser.store.readText(folder) ?? '');
      if (!parsed.ok) throw new Error(`the stored file does not read ok: ${parsed.code}`);
      return parsed.file.doc;
    },
  });
}

async function opened(options: { importer?: FileImporter } = {}): Promise<Rig> {
  const r = start(options);
  await r.session.start();
  await r.session.createProject({ name: 'Job', jobNumber: '' });
  return r;
}

const project = (r: Rig) => {
  const { screen } = r.session.getState();
  if (screen.kind !== 'workspace') throw new Error('no project is open');
  return screen.project;
};
const idle = (state: SessionState): boolean => state.busy === 0 && !state.savePending;
/** Nothing is waiting to be saved (a batch of files may still be running, which counts as busy). */
const nothingToSave = (state: SessionState): boolean => !state.savePending;

describe('an open project', () => {
  it('has the document of the file in a store, and nothing to save', async () => {
    const r = await opened();
    const { screen } = r.session.getState();
    expect(screen.kind === 'workspace' && screen.project.store.getState()).toBe(screen.kind === 'workspace' && screen.file.doc);
    expect(project(r).saver.getState()).toEqual({ kind: 'saved' });
    expect(r.session.getState()).toMatchObject({ savePending: false, importing: null, busy: 0 });
    expect(r.saveCalls).toBe(0);
  });

  it('a change is saved by itself; the session counts the pending save, which is what "idle" waits for', async () => {
    const r = await opened();
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-7' }));
    expect(r.session.getState().savePending).toBe(true);
    expect(project(r).saver.getState()).toEqual({ kind: 'saving' });
    expect(r.onDisk('Job').info.jobNumber).toBe('');
    await r.until(idle);
    expect(r.onDisk('Job').info.jobNumber).toBe('J-7');
    expect(project(r).saver.getState()).toEqual({ kind: 'saved' });
    expect(project(r).store.isDirty).toBe(false);
    expect(r.saveCalls).toBe(1);
  });

  it('the file that is written carries this program’s version, the time and the view as it is', async () => {
    const r = await opened();
    const view = { currentSheetId: null, sheets: {} };
    project(r).setView(view);
    expect(project(r).getView()).toBe(view);
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-8' }));
    await r.until(idle);
    const parsed = parseProjectFile(r.store.readText('Job') ?? '');
    expect(parsed.ok && parsed.file).toMatchObject({ appVersion: '0.1.0', view });
    expect(parsed.ok && Number.isNaN(Date.parse(parsed.file.savedAt))).toBe(false);
  });

  it('a save that fails is counted as not pending, shows its cause, and the next change saves', async () => {
    const r = await opened();
    r.saveAnswer = { ok: false, kind: 'failed', cause: 'disk full' };
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-1' }));
    await r.until(idle);
    expect(project(r).saver.getState()).toEqual({ kind: 'not-saved', cause: 'disk full' });
    expect(r.lines.some((l) => l === 'error save of revision 1 failed: disk full')).toBe(true);
    r.saveAnswer = null;
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-2' }));
    await r.until(idle);
    expect(project(r).saver.getState()).toEqual({ kind: 'saved' });
    expect(r.onDisk('Job').info.jobNumber).toBe('J-2');
  });
});

describe('leaving the project', () => {
  it('← Projects saves what is not saved yet before Home shows, and stops saving for that project', async () => {
    const r = await opened();
    const left = project(r);
    left.store.dispatch(updateProjectInfo({ jobNumber: 'J-9' }));
    await r.session.backToProjects();
    expect(r.session.getState()).toMatchObject({ screen: { kind: 'home' }, savePending: false, busy: 0 });
    expect(r.onDisk('Job').info.jobNumber).toBe('J-9');
    const { projects } = r.session.getState();
    expect(projects.state === 'ready' && projects.projects[0]?.jobNumber).toBe('J-9');
    // The project that was left no longer saves.
    const calls = r.saveCalls;
    left.store.dispatch(updateProjectInfo({ jobNumber: 'after leaving' }));
    await expect(left.saver.flush()).resolves.toMatchObject({ saved: false });
    expect(r.saveCalls).toBe(calls);
    expect(r.onDisk('Job').info.jobNumber).toBe('J-9');
  });

  it('when that save fails the project stays open and a notice says why; ← Projects again leaves', async () => {
    const r = await opened();
    r.saveAnswer = { ok: false, kind: 'failed', cause: 'disk full' };
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-9' }));
    await r.session.backToProjects();
    expect(r.session.getState().screen.kind).toBe('workspace');
    expect(r.session.getState().notices.map((n) => [n.kind, n.sticky, n.text])).toEqual([
      ['error', true, 'Your latest changes to Job are not saved in the project (disk full). Choose ← Projects again to leave without them.'],
    ]);
    expect(notSavedSentence('Job', 'disk full')).toBe('Your latest changes to Job are not saved in the project (disk full).');

    // The disk has room again: nothing is lost, and leaving needs no second notice.
    r.saveAnswer = null;
    await r.session.backToProjects();
    expect(r.session.getState().screen.kind).toBe('home');
    expect(r.onDisk('Job').info.jobNumber).toBe('J-9');
    expect(r.session.getState().notices).toHaveLength(1);
  });

  it('a second ← Projects leaves although the save still fails, and the log says that work was left unsaved', async () => {
    const r = await opened();
    r.saveAnswer = new Error('Refused: something.');
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-9' }));
    await r.session.backToProjects();
    expect(r.session.getState().screen.kind).toBe('workspace');
    await r.session.backToProjects();
    expect(r.session.getState()).toMatchObject({ screen: { kind: 'home' }, savePending: false });
    expect(r.lines.some((l) => l === 'error left a project with unsaved changes: Refused: something.')).toBe(true);
    expect(r.onDisk('Job').info.jobNumber).toBe('');
  });

  it('closing the window saves what is not saved yet; it never holds the window, also when the save fails', async () => {
    const r = await opened();
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-10' }));
    await r.session.prepareToClose();
    expect(r.onDisk('Job').info.jobNumber).toBe('J-10');
    expect(r.session.getState().screen.kind).toBe('workspace');
    // The log says that the change was written because the window was closing.
    const closing = r.lines.filter((l) => l.startsWith('info the window is closing'));
    expect(closing).toEqual(['info the window is closing: saving what is not saved yet', 'info the window is closing: saved']);
    // With everything on disk already, closing says and writes nothing.
    const callsBefore = r.saveCalls;
    await r.session.prepareToClose();
    expect(r.saveCalls).toBe(callsBefore);
    expect(r.lines.filter((l) => l.startsWith('info the window is closing'))).toHaveLength(2);

    r.saveAnswer = { ok: false, kind: 'failed', cause: 'disk full' };
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-11' }));
    await r.session.prepareToClose();
    expect(r.lines.some((l) => l === 'error the window is closing with unsaved changes: disk full')).toBe(true);
    // With no project open there is nothing to do.
    const home = start();
    await home.session.start();
    await expect(home.session.prepareToClose()).resolves.toBeUndefined();
  });
});

describe('Add files…', () => {
  it('without an import wired in, says that this part is not built, and opens no dialog', async () => {
    const r = await opened();
    await r.session.addFiles();
    expect(r.session.getState().error?.message).toBe('This part of the program is not built yet (raster.importFiles).');
    expect(r.dialogs).toBe(0);
  });

  it('does nothing outside a project', async () => {
    const r = start({ importer: createCopyOnlyImporter(createBrowserPlatform({ appVersion: '0.1.0' }).platform) });
    await r.session.start();
    await r.session.addFiles();
    expect(r.dialogs).toBe(0);
    expect(r.session.getState().error).toBeNull();
  });

  it('a cancelled dialog adds nothing', async () => {
    let calls = 0;
    const r = await opened({ importer: { importFiles: () => Promise.resolve([]).finally(() => (calls += 1)) } });
    await r.session.addFiles();
    expect(r.dialogs).toBe(1);
    expect(calls).toBe(0);
    expect(r.saveCalls).toBe(0);
  });

  /** An import that does step 1 of 8.9 (the copy) through the platform, as the raster service will. */
  const copying = (r: () => Rig): FileImporter => ({ importFiles: (...args) => createCopyOnlyImporter(r().platform, () => new Date('2026-12-18T10:00:00.000Z')).importFiles(...args) });

  it('hands the picked files to the import with the project and its id maker, and dispatches one importSheets per file', async () => {
    const r: Rig = await opened({ importer: copying(() => r) });
    const a = pdf(3000);
    const b = pdf(500);
    r.picks = [new File([a], 'Bid Set.pdf'), new File([b], 'M-101.pdf')];
    const seen: (ImportProgress | null)[] = [];
    r.session.subscribe(() => {
      const { importing } = r.session.getState();
      if (JSON.stringify(seen.at(-1)) !== JSON.stringify(importing)) seen.push(importing);
    });
    await r.session.addFiles();
    await r.until(idle);

    const sources = Object.values(r.doc().sources);
    expect(sources.map((s) => [s.originalName, s.kind, s.byteLength, s.file === `${s.id}.pdf`])).toEqual([
      ['Bid Set.pdf', 'pdf', 3000, true],
      ['M-101.pdf', 'pdf', 500, true],
    ]);
    // Each file was its own command: two undo steps.
    const store = project(r).store;
    expect(store.undoLabel).toBe('Add sheets');
    store.undo();
    expect(Object.values(r.doc().sources).map((s) => s.originalName)).toEqual(['Bid Set.pdf']);
    store.redo();
    await r.until(idle);
    // The copies are in the project and the saved file names them.
    expect(r.store.sourceNames('Job')).toEqual(sources.map((s) => s.file).sort());
    // (The file keeps its records in id order; the comparison is by name.)
    const byName = (list: readonly { originalName: string; sha256: string }[]): string[][] => list.map((s) => [s.originalName, s.sha256]).sort();
    expect(byName(Object.values(r.onDisk('Job').sources))).toEqual(byName(sources));
    expect(r.store.readSource('Job', sources[0]!.file)).toEqual(a);
    // The progress line showed each file and is gone.
    expect(seen.filter((p) => p !== null).map((p) => [p.fileIndex, p.fileCount, p.fileName])).toEqual([
      [0, 2, 'Bid Set.pdf'],
      [1, 2, 'M-101.pdf'],
    ]);
    expect(r.session.getState().importing).toBeNull();
    // No sheets were added (this stand-in adds sources only), so no "sheets added" notice.
    expect(r.session.getState().notices).toEqual([]);
    expect(sheetsAddedSentence(1)).toBe('1 sheet added.');
    expect(sheetsAddedSentence(12)).toBe('12 sheets added.');
  });

  it('a file that is not added shows its message in a notice that stays, and the other files are still added', async () => {
    const r: Rig = await opened({ importer: copying(() => r) });
    r.picks = [new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'scan.png'), new File([pdf(200)], 'good.pdf')];
    await r.session.addFiles();
    await r.until(idle);
    expect(r.session.getState().notices.map((n) => [n.kind, n.sticky, n.text])).toEqual([['error', true, 'scan.png: This version can only add PDF files.']]);
    expect(Object.values(r.doc().sources).map((s) => s.originalName)).toEqual(['good.pdf']);
    expect(r.store.sourceNames('Job')).toHaveLength(1);
    expect(r.lines.some((l) => l.startsWith('warn import: unsupported: This version can only add PDF files.'))).toBe(true);
  });

  it('a command the document refuses adds nothing, and the copy made for it is discarded', async () => {
    const r: Rig = await opened({
      importer: {
        async importFiles(handle, files, ids, _onProgress, onFile) {
          const results: FileImportOutcome[] = [];
          for (const picked of files) {
            const added = await r.platform.sources.add(handle, picked, ids());
            if (!added.ok) throw new Error(added.detail);
            // A source whose page count is not a whole number: the core refuses it.
            const command = { sources: [{ id: added.file.slice(0, 12), kind: 'pdf', file: added.file, originalName: picked.name, byteLength: added.byteLength, sha256: added.sha256, pageCount: 0.5, importedAt: '2026-12-18T10:00:00.000Z' }], sheets: [] } as ImportSheetsArgs;
            const result: FileImportOutcome = { outcome: 'imported', originalName: picked.name, command };
            results.push(result);
            onFile(result);
          }
          return results;
        },
      },
    });
    r.picks = [new File([pdf(200)], 'a.pdf')];
    await r.session.addFiles();
    await r.until((state) => idle(state) && r.store.sourceNames('Job').length === 0);
    expect(r.doc().sources).toEqual({});
    expect(r.session.getState().error?.details).toContain('Where: adding the sheets of a file');
    expect(r.store.sourceNames('Job')).toEqual([]);
    expect(r.saveCalls).toBe(0);
  });

  it('an import that fails altogether is reported and leaves the session usable', async () => {
    const r = await opened({ importer: { importFiles: () => Promise.reject(new Error('the worker went away')) } });
    r.picks = [new File([pdf(200)], 'a.pdf')];
    await r.session.addFiles();
    expect(r.session.getState().error?.message).toBe('the worker went away');
    expect(r.session.getState()).toMatchObject({ importing: null, busy: 0 });
  });

  it('one batch at a time: a second Add files while one runs does nothing', async () => {
    let release: () => void = () => undefined;
    const r = await opened({ importer: { importFiles: () => new Promise<FileImportOutcome[]>((resolve) => (release = () => resolve([]))) } });
    r.picks = [new File([pdf(200)], 'a.pdf')];
    const first = r.session.addFiles();
    await r.until((state) => state.importing !== null);
    await r.session.addFiles();
    expect(r.dialogs).toBe(1);
    release();
    await first;
    expect(r.session.getState().importing).toBeNull();
  });

  /**
   * An import of two files that the test steps through: file 1 is copied and ends at once;
   * file 2 is copied and then waits for `finishSecond`, or adds nothing when it was told to stop.
   */
  function stepped(r: () => Rig): { importer: FileImporter; signal(): AbortSignal | undefined; secondCopied: Promise<string>; finishSecond(): void } {
    let seenSignal: AbortSignal | undefined;
    let finishSecond: () => void = () => undefined;
    const waitForSecond = new Promise<void>((resolve) => (finishSecond = resolve));
    let copied: (file: string) => void = () => undefined;
    const secondCopied = new Promise<string>((resolve) => (copied = resolve));
    const importer: FileImporter = {
      async importFiles(handle, files, ids, _onProgress, onFile, signal) {
        seenSignal = signal;
        const results: FileImportOutcome[] = [];
        for (const [index, picked] of files.entries()) {
          const id = ids();
          const added = await r().platform.sources.add(handle, picked, id);
          if (!added.ok) throw new Error(added.detail);
          if (index === 1) {
            copied(added.file);
            await waitForSecond;
            if (signal?.aborted === true) {
              // Stop (8.9): the unfinished file adds nothing, and its copy goes.
              await r().platform.sources.discard(handle, added.file);
              break;
            }
          }
          const command: ImportSheetsArgs = { sources: [{ id, kind: added.kind, file: added.file, originalName: picked.name, byteLength: added.byteLength, sha256: added.sha256, pageCount: 1, importedAt: '2026-12-18T10:00:00.000Z' }], sheets: [] };
          const result: FileImportOutcome = { outcome: 'imported', originalName: picked.name, command };
          results.push(result);
          onFile(result);
        }
        return results;
      },
    };
    return { importer, signal: () => seenSignal, secondCopied, finishSecond };
  }

  it('← Projects while files are being added stops the batch, waits for it, and saves the files that ended', async () => {
    const step: ReturnType<typeof stepped> = stepped(() => r);
    const r: Rig = await opened({ importer: step.importer });
    r.picks = [new File([pdf(300)], 'first.pdf'), new File([pdf(400)], 'second.pdf')];
    const adding = r.session.addFiles();
    await step.secondCopied;
    expect(step.signal()?.aborted).toBe(false);

    const leaving = r.session.backToProjects();
    // The import was told to stop, and the project is still open while it has not returned.
    await Promise.resolve();
    expect(step.signal()?.aborted).toBe(true);
    expect(r.session.getState().screen.kind).toBe('workspace');
    step.finishSecond();
    await Promise.all([adding, leaving]);

    expect(r.session.getState()).toMatchObject({ screen: { kind: 'home' }, importing: null, busy: 0, savePending: false });
    // The file that ended is in the saved project; the unfinished one added nothing and left no copy.
    const saved = Object.values(r.onDisk('Job').sources);
    expect(saved.map((s) => s.originalName)).toEqual(['first.pdf']);
    expect(r.store.sourceNames('Job')).toEqual([saved[0]?.file]);
    expect(r.session.getState().error).toBeNull();
    // And files can be added again afterwards, in whatever project is opened next.
    const [card] = await r.platform.library.list();
    if (card === undefined) throw new Error('the project is not listed');
    await r.session.openProject(card.handle);
    await r.session.addFiles();
    expect(r.dialogs).toBe(2);
  });

  it('closing the window while files are being added tells the import to stop and saves what was added', async () => {
    const step: ReturnType<typeof stepped> = stepped(() => r);
    const r: Rig = await opened({ importer: step.importer });
    r.picks = [new File([pdf(300)], 'first.pdf'), new File([pdf(400)], 'second.pdf')];
    const adding = r.session.addFiles();
    await step.secondCopied;
    await r.session.prepareToClose();
    expect(step.signal()?.aborted).toBe(true);
    expect(Object.values(r.onDisk('Job').sources).map((s) => s.originalName)).toEqual(['first.pdf']);
    step.finishSecond();
    await adding;
  });

  it('a file that ends after its project is no longer open is not added, and its copy is discarded', async () => {
    const step: ReturnType<typeof stepped> = stepped(() => r);
    const r: Rig = await opened({ importer: { importFiles: (handle, files, ids, onProgress, onFile) => step.importer.importFiles(handle, files, ids, onProgress, onFile) } });
    r.picks = [new File([pdf(300)], 'first.pdf'), new File([pdf(400)], 'second.pdf')];
    const adding = r.session.addFiles();
    const secondFile = await step.secondCopied;
    await r.until(nothingToSave);
    const left = project(r);
    expect(r.store.sourceNames('Job')).toContain(secondFile);
    // The only way out of a project that does not wait for the batch: the test screen.
    r.session.showControls();
    step.finishSecond();
    await adding;
    await r.until((state) => state.busy === 0 && !r.store.sourceNames('Job').includes(secondFile));
    expect(Object.values(left.store.getState().sources).map((s) => s.originalName)).toEqual(['first.pdf']);
    expect(r.lines).toContain('warn import: a file ended after its project was left; it was not added');
    expect(r.session.getState().notices).toEqual([]);
  });

  it('setImporter wires the import in later (what the test hook and the integration use)', async () => {
    const r: Rig = await opened();
    r.session.setImporter(copying(() => r));
    r.picks = [new File([pdf(200)], 'a.pdf')];
    await r.session.addFiles();
    expect(Object.keys(r.doc().sources)).toHaveLength(1);
    expect(Object.keys(r.doc().sources)[0]).not.toBe(ID);
  });
});
