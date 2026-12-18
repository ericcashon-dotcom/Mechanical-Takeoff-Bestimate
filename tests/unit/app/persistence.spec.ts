import nodeFs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { tmpDir } from '../../../scripts/paths.mjs';
import { createOpenProject } from '../../../src/app/project';
import type { SaveState } from '../../../src/app/autosave';
import { parseProjectFile, updateProjectInfo } from '../../../src/core/index';
import type { ProjectFile } from '../../../src/core/index';
import type { AtomicFs } from '../../../src/main/atomicSave';
import { createHandleTable } from '../../../src/main/handles';
import { createLibrary } from '../../../src/main/library';
import type { Logger } from '../../../src/main/log';
import { createRealPathGuard } from '../../../src/main/pathGuard';
import { createKeyedQueue } from '../../../src/main/saveQueue';
import type { Platform } from '../../../src/platform/types';

/**
 * The persistence test of docs/ARCHITECTURE.md section 14 item 5, bare slice, "overlapping
 * saves": the page's save controller on top of main's real library and a real folder. The
 * final rename of the first save answers EBUSY (what Windows reports while an antivirus or
 * a sync program holds the file) while three more changes arrive. There are never two
 * writes in flight, the file ends at the newest revision, and Saved shows only then.
 *
 * The hold is not timed with a clock: the rename stays busy until the test has made its
 * three changes, each one after a further EBUSY answer, so the order of events is fixed.
 */
const TMP = path.join(tmpDir, `unit-persistence-${String(process.pid)}`);
afterAll(() => nodeFs.rm(TMP, { recursive: true, force: true }));

const quiet: Logger = { log: () => undefined, debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined, file: '' };

describe('overlapping saves, page and main together', () => {
  it('an EBUSY on the first save’s final rename while three more changes arrive: one write at a time, the newest revision on disk, Saved only then', async () => {
    const root = path.join(TMP, 'Projects');
    await nodeFs.mkdir(TMP, { recursive: true });

    // --- main: the real library, with a rename that can be held busy -------------------
    let held = false;
    let busyAnswers = 0;
    let onBusy: (() => void) | null = null;
    const stages: string[] = [];
    let writesInFlight = 0;
    let mostWritesInFlight = 0;
    const fs: AtomicFs = {
      open: nodeFs.open,
      unlink: nodeFs.unlink,
      copyFile: nodeFs.copyFile,
      readdir: (p) => nodeFs.readdir(p),
      stat: nodeFs.stat,
      rename: async (from, to) => {
        if (held && String(to).endsWith(`${path.sep}project.json`)) {
          busyAnswers += 1;
          onBusy?.();
          throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        }
        return nodeFs.rename(from, to);
      },
    };
    const handles = createHandleTable();
    const library = createLibrary({
      libraryDir: root,
      appVersion: '0.1.0',
      log: quiet,
      guard: createRealPathGuard(),
      handles,
      queue: createKeyedQueue(),
      saveOptions: {
        fs,
        retries: 100_000,
        // The retry waits of the atomic save, without real time: one turn of the event loop each.
        sleep: () => new Promise<void>((resolve) => setImmediate(resolve)),
        onStage: (stage) => {
          if (stage === 'write-temp') {
            writesInFlight += 1;
            mostWritesInFlight = Math.max(mostWritesInFlight, writesInFlight);
            stages.push('start');
          } else if (stage === 'done') {
            writesInFlight -= 1;
            stages.push('end');
          }
        },
      },
    });
    const nextBusyAnswer = (): Promise<void> =>
      new Promise<void>((resolve) => {
        onBusy = () => {
          onBusy = null;
          resolve();
        };
      });

    // --- page: the open project and its save controller, calling main as IPC would ------
    const handle = await library.create({ name: 'Job', jobNumber: '' });
    const loaded = await library.load(handle);
    if (!loaded.ok) throw new Error(loaded.problem);
    stages.length = 0;
    mostWritesInFlight = 0;
    const received: string[] = [];
    let callsInFlight = 0;
    let mostCallsInFlight = 0;
    const platform = {
      appVersion: '0.1.0',
      project: {
        save: async (h: typeof handle, file: ProjectFile) => {
          callsInFlight += 1;
          mostCallsInFlight = Math.max(mostCallsInFlight, callsInFlight);
          received.push(file.doc.info.jobNumber);
          try {
            // What crosses IPC is a copy, never the page's own frozen document.
            return await library.save(h, structuredClone(file));
          } finally {
            callsInFlight -= 1;
          }
        },
      },
      shell: { log: () => undefined },
    } as unknown as Platform;
    const project = createOpenProject({ platform, handle, file: loaded.file, debounceMs: 1, maxWaitMs: 5 });
    const marked: number[] = [];
    const markSaved = project.store.markSaved.bind(project.store);
    project.store.markSaved = (revision) => {
      marked.push(revision);
      markSaved(revision);
    };

    const onDisk = async (): Promise<string> => {
      const parsed = parseProjectFile(await nodeFs.readFile(path.join(root, 'Job', 'project.json'), 'utf8'));
      if (!parsed.ok) throw new Error(`project.json does not read ok: ${parsed.code}`);
      return parsed.file.doc.info.jobNumber;
    };
    /** Every state the top bar would have shown, with what the file on disk held at that moment. */
    const shown: { state: SaveState['kind']; revision: number }[] = [];
    let savedSeen: (() => void) | null = null;
    project.saver.subscribe(() => {
      const state = project.saver.getState().kind;
      if (shown.at(-1)?.state !== state) shown.push({ state, revision: project.store.revision });
      if (state === 'saved') savedSeen?.();
    });
    const change = (n: number): void => {
      project.store.dispatch(updateProjectInfo({ jobNumber: `change ${String(n)}` }));
    };

    // --- the first save meets a file in use ---------------------------------------------
    held = true;
    const firstBusy = nextBusyAnswer();
    change(1);
    expect(project.saver.getState()).toEqual({ kind: 'saving' });
    await firstBusy;
    // Three more changes arrive while the rename is still being refused.
    for (const n of [2, 3, 4]) {
      const again = nextBusyAnswer();
      change(n);
      await again;
      expect(writesInFlight, 'the first save is still the only write').toBe(1);
      expect(callsInFlight).toBe(1);
      expect(project.saver.getState(), `after change ${String(n)}`).toEqual({ kind: 'saving' });
      expect(await onDisk(), 'the file on disk is still the one before').toBe('');
    }
    expect(received).toEqual(['change 1']);
    expect(busyAnswers).toBeGreaterThanOrEqual(4);
    expect(marked).toEqual([]);

    // --- the file is let go ----------------------------------------------------------------
    const saved = new Promise<void>((resolve) => (savedSeen = resolve));
    held = false;
    await saved;

    // Never two writes in flight, at the page's call and inside main's atomic save.
    expect(mostCallsInFlight).toBe(1);
    expect(mostWritesInFlight).toBe(1);
    // One save was in flight and ONE was waiting: the three changes made one more save, of the newest document.
    expect(received).toEqual(['change 1', 'change 4']);
    expect(stages).toEqual(['start', 'end', 'start', 'end']);
    // markSaved got the revision each save wrote: 1 while the store was at 4, then 4.
    expect(marked).toEqual([1, 4]);
    expect(project.store.revision).toBe(4);
    expect(project.store.isDirty).toBe(false);
    // The file ends at the newest revision, and the save before it is the backup.
    expect(await onDisk()).toBe('change 4');
    const bak = parseProjectFile(await nodeFs.readFile(path.join(root, 'Job', 'project.json.bak'), 'utf8'));
    expect(bak.ok && bak.file.doc.info.jobNumber).toBe('change 1');
    expect((await nodeFs.readdir(path.join(root, 'Job'))).sort()).toEqual(['project.json', 'project.json.bak']);
    // Saved showed only then: once, at revision 4, after "Saving…" had shown since revision 1.
    expect(shown).toEqual([
      { state: 'saving', revision: 1 },
      { state: 'saved', revision: 4 },
    ]);
    project.dispose();
  }, 60_000);

  it('a save that main reports as failed shows Not saved with main’s cause, and the next change saves', async () => {
    const root = path.join(TMP, 'Projects 2');
    let fail = false;
    const fs: AtomicFs = {
      open: nodeFs.open,
      unlink: nodeFs.unlink,
      copyFile: nodeFs.copyFile,
      readdir: (p) => nodeFs.readdir(p),
      stat: nodeFs.stat,
      rename: async (from, to) => {
        if (fail && String(to).endsWith(`${path.sep}project.json`)) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        return nodeFs.rename(from, to);
      },
    };
    const library = createLibrary({ libraryDir: root, appVersion: '0.1.0', log: quiet, guard: createRealPathGuard(), handles: createHandleTable(), queue: createKeyedQueue(), saveOptions: { fs } });
    const handle = await library.create({ name: 'Job', jobNumber: '' });
    const loaded = await library.load(handle);
    if (!loaded.ok) throw new Error(loaded.problem);
    const platform = { appVersion: '0.1.0', project: { save: (h: typeof handle, file: ProjectFile) => library.save(h, structuredClone(file)) }, shell: { log: () => undefined } } as unknown as Platform;
    const project = createOpenProject({ platform, handle, file: loaded.file, debounceMs: 1, maxWaitMs: 5 });
    const next = (kind: SaveState['kind']): Promise<void> =>
      new Promise<void>((resolve) => {
        const off = project.saver.subscribe(() => {
          if (project.saver.getState().kind !== kind) return;
          off();
          resolve();
        });
      });

    fail = true;
    const failed = next('not-saved');
    project.store.dispatch(updateProjectInfo({ jobNumber: 'change 1' }));
    await failed;
    expect(project.saver.getState()).toEqual({ kind: 'not-saved', cause: 'disk full' });
    expect(project.store.isDirty).toBe(true);
    await expect(project.saver.flush()).resolves.toEqual({ saved: false, cause: 'disk full' });
    // Nothing was written over the good file, and no temp file is left.
    const parsed = parseProjectFile(await nodeFs.readFile(path.join(root, 'Job', 'project.json'), 'utf8'));
    expect(parsed.ok && parsed.file.doc.info.jobNumber).toBe('');
    expect((await nodeFs.readdir(path.join(root, 'Job'))).filter((n) => n.includes('.tmp'))).toEqual([]);

    fail = false;
    const saved = next('saved');
    project.store.dispatch(updateProjectInfo({ jobNumber: 'change 2' }));
    await saved;
    const after = parseProjectFile(await nodeFs.readFile(path.join(root, 'Job', 'project.json'), 'utf8'));
    expect(after.ok && after.file.doc.info.jobNumber).toBe('change 2');
    expect(project.store.isDirty).toBe(false);
    project.dispose();
  }, 60_000);
});
