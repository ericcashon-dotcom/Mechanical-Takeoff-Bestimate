import { describe, expect, it } from 'vitest';
import { createCopyOnlyImporter } from '../../../src/app/importer';
import type { FileImporter, FileImportOutcome, ImportProgress } from '../../../src/app/importer';
import { createSession, notSavedSentence, rescueSentence, sheetsAddedSentence } from '../../../src/app/session';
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
  const session = createSession({ platform, saveDebounceMs: 1, saveMaxWaitMs: 5, saveOnCloseTimeoutMs: 2000, importStopWaitMs: 300, ...(options.importer ? { importer: options.importer } : {}) });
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

  it('when that save fails, ← Projects asks Try again / Close anyway / Stay; Stay keeps the project open, Try again saves and leaves', async () => {
    const r = await opened();
    r.saveAnswer = { ok: false, kind: 'failed', cause: 'disk full', rescueName: 'Job-20261218T100000Z.json' };
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-9' }));
    const leaving = r.session.backToProjects();
    await r.until((s) => s.question !== null);
    expect(r.session.getState().question).toEqual({ projectName: 'Job', cause: 'disk full', rescueName: 'Job-20261218T100000Z.json', leaving: 'project', trying: false });
    expect(notSavedSentence('Job', 'disk full')).toBe('Your latest changes to Job are not saved in the project (disk full).');
    expect(rescueSentence('Job-20261218T100000Z.json')).toBe("A copy is kept in Pipe Takeoff's rescue folder, next to its log files, as Job-20261218T100000Z.json.");
    expect(rescueSentence(undefined)).toBe('No copy could be kept either: the log file says why.');
    r.session.answerQuestion('stay');
    await leaving;
    expect(r.session.getState()).toMatchObject({ screen: { kind: 'workspace' }, question: null });
    expect(r.lines).toContain('info the user chose to stay with changes that are not saved');

    // Asked again; the disk has room again by the time the user tries again: saved, then Home.
    const again = r.session.backToProjects();
    await r.until((s) => s.question !== null);
    r.saveAnswer = null;
    r.session.answerQuestion('try-again');
    await again;
    expect(r.session.getState()).toMatchObject({ screen: { kind: 'home' }, question: null });
    expect(r.onDisk('Job').info.jobNumber).toBe('J-9');
    expect(r.session.getState().notices).toEqual([]);
  });

  it('Try again that fails again asks again with the new cause; Close anyway leaves, and the log says work was left unsaved', async () => {
    const r = await opened();
    r.saveAnswer = new Error('Refused: something.');
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-9' }));
    const leaving = r.session.backToProjects();
    await r.until((s) => s.question !== null);
    expect(r.session.getState().question).toMatchObject({ cause: 'Refused: something.', trying: false });
    expect(r.session.getState().question?.rescueName).toBeUndefined();
    r.saveAnswer = { ok: false, kind: 'failed', cause: 'disk full' };
    r.session.answerQuestion('try-again');
    await r.until((s) => s.question?.cause === 'disk full' && !s.question.trying);
    r.session.answerQuestion('close-anyway');
    await leaving;
    expect(r.session.getState()).toMatchObject({ screen: { kind: 'home' }, savePending: false, question: null });
    expect(r.lines).toContain('error left with changes that are not saved (disk full); rescue copy: none');
    expect(r.onDisk('Job').info.jobNumber).toBe('');
  });

  it('closing the window saves what is not saved yet; when it cannot, it asks, and Stay keeps the window open', async () => {
    const r = await opened();
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-10' }));
    await expect(r.session.prepareToClose()).resolves.toBe('close');
    expect(r.onDisk('Job').info.jobNumber).toBe('J-10');
    expect(r.session.getState().screen.kind).toBe('workspace');
    // The log says that the change was written because the window was closing.
    const closing = r.lines.filter((l) => l.startsWith('info the window is closing'));
    expect(closing).toEqual(['info the window is closing: saving what is not saved yet', 'info the window is closing: saved']);
    // With everything on disk already, closing says and writes nothing.
    const callsBefore = r.saveCalls;
    await expect(r.session.prepareToClose()).resolves.toBe('close');
    expect(r.saveCalls).toBe(callsBefore);
    expect(r.lines.filter((l) => l.startsWith('info the window is closing'))).toHaveLength(2);

    r.saveAnswer = { ok: false, kind: 'failed', cause: 'disk full' };
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-11' }));
    let asked = 0;
    const closingNow = r.session.prepareToClose('close', () => (asked += 1));
    await r.until((s) => s.question !== null);
    expect(asked).toBe(1);
    expect(r.session.getState().question).toMatchObject({ leaving: 'window', cause: 'disk full' });
    r.session.answerQuestion('stay');
    await expect(closingNow).resolves.toBe('stay');

    // Close anyway closes, and the log says so.
    const closingAgain = r.session.prepareToClose();
    await r.until((s) => s.question !== null);
    r.session.answerQuestion('close-anyway');
    await expect(closingAgain).resolves.toBe('close');
    expect(r.lines).toContain('error the window is closing with unsaved changes');
    // With no project open there is nothing to do.
    const home = start();
    await home.session.start();
    await expect(home.session.prepareToClose()).resolves.toBe('close');
  });

  it('a session end (log off, shut down) flushes and never asks; an open question is closed for the user', async () => {
    const r = await opened();
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-12' }));
    await expect(r.session.prepareToClose('session-end')).resolves.toBe('close');
    expect(r.onDisk('Job').info.jobNumber).toBe('J-12');

    r.saveAnswer = { ok: false, kind: 'failed', cause: 'disk full' };
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-13' }));
    await expect(r.session.prepareToClose('session-end')).resolves.toBe('close');
    expect(r.session.getState().question).toBeNull();
    expect(r.lines).toContain('error the session is ending with unsaved changes: disk full');

    // The user is being asked when Windows ends the session.
    const asking = r.session.prepareToClose();
    await r.until((s) => s.question !== null);
    await expect(r.session.prepareToClose('session-end')).resolves.toBe('close');
    await expect(asking).resolves.toBe('close');
    expect(r.session.getState().question).toBeNull();
  });

  it('closing the window during ← Projects joins its question; Close anyway closes the window', async () => {
    const r = await opened();
    r.saveAnswer = { ok: false, kind: 'failed', cause: 'disk full' };
    project(r).store.dispatch(updateProjectInfo({ jobNumber: 'J-14' }));
    const leaving = r.session.backToProjects();
    await r.until((s) => s.question !== null);
    let asked = 0;
    const closing = r.session.prepareToClose('close', () => (asked += 1));
    await r.until((s) => s.question?.leaving === 'window');
    expect(asked).toBe(1);
    r.session.answerQuestion('close-anyway');
    await expect(closing).resolves.toBe('close');
    await leaving;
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

  it('closing the window while files are being added tells the import to stop, waits for it, and saves what was added; the unfinished copy goes', async () => {
    const step: ReturnType<typeof stepped> = stepped(() => r);
    const r: Rig = await opened({ importer: step.importer });
    r.picks = [new File([pdf(300)], 'first.pdf'), new File([pdf(400)], 'second.pdf')];
    const adding = r.session.addFiles();
    const secondFile = await step.secondCopied;
    const closing = r.session.prepareToClose();
    await Promise.resolve();
    expect(step.signal()?.aborted).toBe(true);
    // The page in hand finishes; only then is the window allowed to close.
    step.finishSecond();
    await expect(closing).resolves.toBe('close');
    await adding;
    const saved = Object.values(r.onDisk('Job').sources);
    expect(saved.map((s) => s.originalName)).toEqual(['first.pdf']);
    await r.until((state) => state.busy === 0);
    expect(r.store.sourceNames('Job')).not.toContain(secondFile);
  });

  it('an import that does not stop in time does not hold the window: after the wait, what was added is saved', async () => {
    const step: ReturnType<typeof stepped> = stepped(() => r);
    const r: Rig = await opened({ importer: step.importer });
    r.picks = [new File([pdf(300)], 'first.pdf'), new File([pdf(400)], 'second.pdf')];
    const adding = r.session.addFiles();
    await step.secondCopied;
    const started = Date.now();
    await expect(r.session.prepareToClose()).resolves.toBe('close');
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(r.lines).toContain('warn the import did not stop within 300 ms; saving what it has added so far');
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
