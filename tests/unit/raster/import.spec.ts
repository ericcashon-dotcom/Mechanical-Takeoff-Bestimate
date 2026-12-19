/**
 * The import controller (docs/ARCHITECTURE.md 8.2, 8.9, 8.14) against a Platform and a
 * worker of the test's own: the copy comes first, the data of ONE importSheets command per
 * file, every refusal of the table of 8.9 with its message and with the copy removed, the
 * progress line, Stop, and stepping aside for the sheet on screen. The core itself checks
 * the command the controller builds.
 */
import { describe, expect, it } from 'vitest';
import { createDocStore, createIdGenerator, importSheets, newProjectDoc, validateProjectDoc } from '../../../src/core/index';
import type { IdGenerator } from '../../../src/core/index';
import type { AddSourceResult, PickedFile, Platform, ProjectHandle } from '../../../src/platform/types';
import type { FileImportResult, ImportProgress, SelfTestResult, SheetNote } from '../../../src/raster/api';
import { baseName, importFiles, refusal, sheetName } from '../../../src/raster/import';
import { Scheduler } from '../../../src/raster/service';
import type { ServiceContext } from '../../../src/raster/service';
import type { ImportPageResult } from '../../../src/raster/worker/protocol';
import { WorkerFailure, WorkerTimeout } from '../../../src/raster/workerClient';
import type { WorkerClient } from '../../../src/raster/workerClient';

const PROJECT = 'ph_00000000000000000000000000000000' as ProjectHandle;

/** Ids in a known order: S0000000000a, S0000000000b, ... (the core's id form). */
function countingIds(): IdGenerator {
  let n = 0;
  return () => `S0000000000${'abcdefghijklmnopqrstuvwxyz'[n++] ?? '_'}`;
}

function page(over: Partial<ImportPageResult> = {}): ImportPageResult {
  return {
    widthPx: 10900,
    heightPx: 7351,
    pxPerInch: 300,
    pxPerPoint: 300 / 72,
    pdfPage: { view: [0, 0, 2616, 1764.24], rotate: 0, userUnit: 1 },
    format: 'jpeg-0.9',
    thumbnailLevel: 6,
    thumbnail: new Uint8Array([1, 2, 3]).buffer,
    notes: [],
    warnings: [],
    ...over,
  };
}

interface FakeFile {
  /** What `sources.add` answers; default: a PDF. */
  readonly add?: AddSourceResult | Error;
  readonly pages?: readonly (ImportPageResult | Error)[];
  readonly labels?: readonly (string | null)[] | null;
  readonly open?: Error;
}

interface Rig {
  readonly ctx: ServiceContext;
  /** Everything that was asked of the platform and the worker, in order. */
  readonly calls: string[];
  readonly thumbs: Map<string, ArrayBuffer>;
  readonly logs: string[];
  /** Called when the worker is asked for a page, before it answers. */
  onPage: ((file: string, pageIndex: number) => void | Promise<void>) | null;
}

function rig(files: Record<string, FakeFile>, selfTest: SelfTestResult = { ok: true }): Rig {
  const calls: string[] = [];
  const thumbs = new Map<string, ArrayBuffer>();
  const logs: string[] = [];
  const bySource = new Map<string, { name: string; file: FakeFile }>();
  let opened: { name: string; file: FakeFile } | null = null;
  const self: Rig = { calls, thumbs, logs, onPage: null, ctx: undefined as unknown as ServiceContext };

  const platform = {
    sources: {
      add: (_h: ProjectHandle, picked: PickedFile, sourceId: string): Promise<AddSourceResult> => {
        calls.push(`add ${picked.name} as ${sourceId}`);
        const file = files[picked.name] ?? {};
        if (file.add instanceof Error) return Promise.reject(file.add);
        const answer: AddSourceResult = file.add ?? { ok: true, file: `${sourceId}.pdf`, kind: 'pdf', byteLength: 83680, sha256: 'ab'.repeat(32) };
        if (answer.ok) bySource.set(answer.file, { name: picked.name, file });
        return Promise.resolve(answer);
      },
      discard: (_h: ProjectHandle, file: string): Promise<void> => {
        calls.push(`discard ${file}`);
        return Promise.resolve();
      },
    },
    thumbs: {
      write: (_h: ProjectHandle, sheetId: string, bytes: ArrayBuffer): Promise<void> => {
        calls.push(`thumb ${sheetId}`);
        thumbs.set(sheetId, bytes);
        return Promise.resolve();
      },
      discard: (_h: ProjectHandle, sheetId: string): Promise<void> => {
        calls.push(`unthumb ${sheetId}`);
        thumbs.delete(sheetId);
        return Promise.resolve();
      },
    },
  } as unknown as Platform;

  const worker = {
    request: async (op: string, args: unknown): Promise<unknown> => {
      if (op === 'open') {
        const file = (args as { source: { url: string } }).source.url;
        calls.push(`open ${file}`);
        const found = bySource.get(file);
        if (found === undefined) throw new Error(`the worker was asked to open a file that was never copied: ${file}`);
        if (found.file.open !== undefined) throw found.file.open;
        opened = found;
        return { pageCount: (found.file.pages ?? [page()]).length, labels: found.file.labels ?? null };
      }
      if (op === 'importPage') {
        const { pageIndex } = args as { pageIndex: number };
        if (opened === null) throw new Error('importPage without an open file');
        calls.push(`page ${String(pageIndex + 1)} of ${opened.name}`);
        await self.onPage?.(opened.name, pageIndex);
        const answer = (opened.file.pages ?? [page()])[pageIndex];
        if (answer === undefined) throw new Error('no such page');
        if (answer instanceof Error) throw answer;
        return answer;
      }
      if (op === 'close') {
        calls.push('close');
        opened = null;
        return true;
      }
      throw new Error(`the import controller must not ask the worker for ${op}`);
    },
  } as unknown as WorkerClient;

  (self as { ctx: ServiceContext }).ctx = {
    platform,
    worker,
    scheduler: new Scheduler(),
    timeoutMs: 60_000,
    selfTest: () => {
      calls.push('selfTest');
      return Promise.resolve(selfTest);
    },
    sourceRef: (_project, file) => Promise.resolve({ ref: { kind: 'url', url: file }, transfer: [] }),
    log: (level, message) => {
      logs.push(`[${level}] ${message}`);
    },
  };
  return self;
}

const picked = (...names: string[]): PickedFile[] => names.map((name) => ({ token: `t-${name}`, name, byteLength: 1 }));

async function run(r: Rig, names: string[], ids: IdGenerator = countingIds(), signal?: AbortSignal): Promise<{ results: FileImportResult[]; progress: ImportProgress[]; onFile: FileImportResult[] }> {
  const progress: ImportProgress[] = [];
  const onFile: FileImportResult[] = [];
  const results = await importFiles(
    r.ctx,
    PROJECT,
    picked(...names),
    ids,
    (p) => progress.push(p),
    (f) => onFile.push(f),
    signal,
  );
  return { results, progress, onFile };
}

describe('sheet names (8.9 step 5)', () => {
  it('the page label when there is one', () => {
    expect(sheetName('Bid Set.pdf', 'M-101', 0, 12)).toBe('M-101');
    expect(sheetName('Bid Set.pdf', '  M-102 ', 1, 12)).toBe('M-102');
  });

  it('else the file name without its extension, with " p. N" when the file has more than one page', () => {
    expect(sheetName('Bid Set.pdf', null, 0, 1)).toBe('Bid Set');
    expect(sheetName('Bid Set.pdf', null, 2, 12)).toBe('Bid Set p. 3');
    expect(sheetName('Bid Set.pdf', '', 2, 12)).toBe('Bid Set p. 3');
    expect(sheetName('Bid Set.pdf', '   ', 0, 1)).toBe('Bid Set');
    expect(sheetName('Bid Set.pdf', undefined, 0, 1)).toBe('Bid Set');
  });

  it('never gives an empty name', () => {
    expect(baseName('plan.v2.PDF')).toBe('plan.v2');
    expect(baseName('.pdf')).toBe('.pdf');
    expect(baseName('noextension')).toBe('noextension');
    expect(baseName('  ')).toBe('Drawing');
    expect(baseName('')).toBe('Drawing');
  });
});

describe('one file (8.9)', () => {
  it('copies first, then probes page by page, and builds one command with every field of the records', async () => {
    const r = rig({
      'Bid Set.pdf': {
        pages: [page(), page({ widthPx: 7200, heightPx: 10800, pdfPage: { view: [0, 0, 2592, 1728], rotate: 90, userUnit: 1 }, thumbnail: new Uint8Array([9]).buffer })],
        labels: ['M-101', null],
      },
    });
    const { results, progress, onFile } = await run(r, ['Bid Set.pdf']);

    // The source id is made before the copy; sheet ids as their pages are reached.
    expect(r.calls).toEqual(['add Bid Set.pdf as S0000000000a', 'selfTest', 'open S0000000000a.pdf', 'page 1 of Bid Set.pdf', 'thumb S0000000000b', 'page 2 of Bid Set.pdf', 'thumb S0000000000c', 'close']);
    expect(results).toHaveLength(1);
    const result = results[0];
    if (result?.outcome !== 'imported') throw new Error('not imported');
    expect(onFile).toEqual(results);
    expect(result.originalName).toBe('Bid Set.pdf');
    expect(result.notes).toEqual([]);
    expect(result.command.sources).toEqual([
      { id: 'S0000000000a', kind: 'pdf', file: 'S0000000000a.pdf', originalName: 'Bid Set.pdf', byteLength: 83680, sha256: 'ab'.repeat(32), pageCount: 2, importedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) as unknown },
    ]);
    expect(result.command.sheets).toEqual([
      {
        id: 'S0000000000b',
        name: 'M-101',
        source: { sourceId: 'S0000000000a', pageIndex: 0 },
        raster: { widthPx: 10900, heightPx: 7351, pxPerInch: 300, pxPerPoint: 300 / 72, orientationTag: null, orientationApplied: false, pdfPage: { view: [0, 0, 2616, 1764.24], rotate: 0, userUnit: 1 } },
      },
      {
        id: 'S0000000000c',
        name: 'Bid Set p. 2',
        source: { sourceId: 'S0000000000a', pageIndex: 1 },
        raster: { widthPx: 7200, heightPx: 10800, pxPerInch: 300, pxPerPoint: 300 / 72, orientationTag: null, orientationApplied: false, pdfPage: { view: [0, 0, 2592, 1728], rotate: 90, userUnit: 1 } },
      },
    ]);
    // The thumbnail of each sheet, under the sheet's id, written once.
    expect([...r.thumbs.keys()]).toEqual(['S0000000000b', 'S0000000000c']);
    expect(new Uint8Array(r.thumbs.get('S0000000000c') ?? new ArrayBuffer(0))).toEqual(new Uint8Array([9]));
    // The progress line: the file starts, then each page with the count.
    expect(progress).toEqual([
      { fileIndex: 0, fileCount: 1, fileName: 'Bid Set.pdf', page: 0, pageCount: null },
      { fileIndex: 0, fileCount: 1, fileName: 'Bid Set.pdf', page: 1, pageCount: 2 },
      { fileIndex: 0, fileCount: 1, fileName: 'Bid Set.pdf', page: 2, pageCount: 2 },
    ]);
    expect(r.logs.some((l) => l.includes('import: "Bid Set.pdf": 2 sheets'))).toBe(true);
  });

  it('the core accepts the command as it is, and the document that results is valid', async () => {
    const r = rig({ 'Bid Set.pdf': { pages: [page(), page()], labels: ['M-101', 'M-102'] } });
    const ids = createIdGenerator();
    const { results } = await run(r, ['Bid Set.pdf'], ids);
    const result = results[0];
    if (result?.outcome !== 'imported') throw new Error('not imported');
    const store = createDocStore(newProjectDoc({ name: 'North Wing' }, ids, '2026-12-18T10:00:00.000Z'));
    expect(store.dispatch(importSheets(result.command))).toBe(true);
    const doc = store.getState();
    expect(doc.sheetOrder).toEqual(result.command.sheets.map((s) => s.id));
    expect(Object.keys(doc.sources)).toEqual([result.command.sources[0]?.id]);
    expect(validateProjectDoc(doc)).toMatchObject({ ok: true });
    // One command per file is one undo step.
    expect(store.undo()).toBe(true);
    expect(store.getState().sheetOrder).toEqual([]);
  });

  it('carries each note with the id its sheet has in the command', async () => {
    const blank: SheetNote = { kind: 'blank-page' };
    const lowered: SheetNote = { kind: 'lowered-resolution', dpi: 212 };
    const r = rig({ 'set.pdf': { pages: [page(), page({ notes: [blank] }), page({ notes: [lowered, { kind: 'reduced-sharpness' }], warnings: ['Warning: something'] })] } });
    const { results } = await run(r, ['set.pdf']);
    const result = results[0];
    if (result?.outcome !== 'imported') throw new Error('not imported');
    const idOf = (index: number): string => result.command.sheets[index]?.id ?? '';
    expect(result.notes).toEqual([
      { sheetId: idOf(1), note: blank },
      { sheetId: idOf(2), note: lowered },
      { sheetId: idOf(2), note: { kind: 'reduced-sharpness' } },
    ]);
    // A pdf.js warning goes to the log with its page.
    expect(r.logs.some((l) => l.includes('page 3') && l.includes('Warning: something'))).toBe(true);
  });
});

describe('what is refused, with its message, and with the copy removed (8.9)', () => {
  const cases: { what: string; file: FakeFile; selfTest?: SelfTestResult; outcome: string; message: string | RegExp; discards: boolean; asksWorker: boolean }[] = [
    { what: 'main refuses a file called .pdf before copying: it is damaged or not a PDF', file: { add: { ok: false, reason: 'unsupported', detail: 'not a PDF' } }, outcome: 'damaged', message: 'This file is damaged or is not a PDF, so it could not be added.', discards: false, asksWorker: false },
    { what: 'the copy fails', file: { add: { ok: false, reason: 'could-not-copy', detail: 'The disk is full.' } }, outcome: 'could-not-copy', message: '"x.pdf" could not be copied into the project: The disk is full.', discards: false, asksWorker: false },
    { what: 'a picture, which this version does not add yet', file: { add: { ok: true, file: 'S0000000000a.png', kind: 'image', byteLength: 5, sha256: 'cd'.repeat(32) } }, outcome: 'unsupported', message: 'This version can only add PDF files.', discards: true, asksWorker: false },
    { what: 'the self-test failed', file: {}, selfTest: { ok: false, reason: 'pdfjs/wasm/jbig2.wasm is missing' }, outcome: 'program-damaged', message: 'Pipe Takeoff is damaged and cannot show scanned drawings. Please reinstall it.', discards: true, asksWorker: false },
    {
      what: 'a user password',
      file: { open: new WorkerFailure('password', 'The PDF is locked with a password', 'PasswordException: No password given') },
      outcome: 'password',
      message: 'This PDF is locked with a password. Open it in your PDF program, save a copy without the password, and add that copy.',
      discards: true,
      asksWorker: true,
    },
    { what: 'a damaged file', file: { open: new WorkerFailure('damaged', 'The file is damaged or is not a PDF', 'InvalidPDFException: Invalid PDF structure.') }, outcome: 'damaged', message: 'This file is damaged or is not a PDF, so it could not be added.', discards: true, asksWorker: true },
    { what: 'a file without pages', file: { pages: [] }, outcome: 'damaged', message: 'This file is damaged or is not a PDF, so it could not be added.', discards: true, asksWorker: true },
    {
      what: 'a page too large even at 1 DPI',
      file: { pages: [page(), new WorkerFailure('too-large', 'This drawing is too large to add (9000000 x 9000000 pixels). Save it at a lower resolution or as a PDF and add that.')] },
      outcome: 'too-large',
      message: 'This drawing is too large to add (9000000 x 9000000 pixels). Save it at a lower resolution or as a PDF and add that.',
      discards: true,
      asksWorker: true,
    },
    {
      what: 'the worker does not answer',
      file: { open: new WorkerTimeout('open') },
      outcome: 'not-responding',
      message: 'The drawing could not be opened (the program did not respond). Try again; if it keeps happening, reinstall Pipe Takeoff.',
      discards: true,
      asksWorker: true,
    },
    { what: 'a page does not answer', file: { pages: [page(), new WorkerTimeout('importPage')] }, outcome: 'not-responding', message: /did not respond/, discards: true, asksWorker: true },
    { what: 'anything else', file: { pages: [new Error('the picture could not be made')] }, outcome: 'failed', message: 'This file could not be added: the picture could not be made.', discards: true, asksWorker: true },
    { what: 'the platform throws while copying', file: { add: new Error('the main process went away') }, outcome: 'failed', message: 'This file could not be added: the main process went away.', discards: false, asksWorker: false },
  ];
  for (const c of cases) {
    it(c.what, async () => {
      const r = rig({ 'x.pdf': c.file }, c.selfTest ?? { ok: true });
      const { results, onFile } = await run(r, ['x.pdf']);
      expect(results).toHaveLength(1);
      const result = results[0];
      expect(result?.outcome).toBe(c.outcome);
      if (result === undefined || result.outcome === 'imported') throw new Error('imported');
      if (typeof c.message === 'string') expect(result.message).toBe(c.message);
      else expect(result.message).toMatch(c.message);
      expect(result.originalName).toBe('x.pdf');
      expect(onFile).toEqual(results);
      // The copy this import made is removed again, and only that.
      expect(r.calls.filter((call) => call.startsWith('discard'))).toEqual(c.discards ? [`discard S0000000000a.${c.outcome === 'unsupported' ? 'png' : 'pdf'}`] : []);
      // So is every thumbnail it wrote for its pages: no file of the failed import is left behind.
      const written = r.calls.filter((call) => call.startsWith('thumb ')).map((call) => call.slice('thumb '.length));
      expect(r.calls.filter((call) => call.startsWith('unthumb ')).map((call) => call.slice('unthumb '.length))).toEqual(written);
      expect([...r.thumbs.keys()]).toEqual([]);
      expect(r.calls.some((call) => call.startsWith('open'))).toBe(c.asksWorker);
      // The worker's document is closed again whenever it was opened.
      if (c.asksWorker) expect(r.calls.filter((call) => !call.startsWith('unthumb')).at(-2)).toBe('close');
      // Every per-file result is in the log.
      expect(r.logs.some((l) => l.includes(`import: "x.pdf": ${c.outcome}`))).toBe(true);
    });
  }

  it('main refuses a file of another name before copying: this version adds PDF files only', async () => {
    for (const name of ['scan.png', 'notes.txt', 'drawing']) {
      const r = rig({ [name]: { add: { ok: false, reason: 'unsupported', detail: 'not a PDF' } } });
      const { results } = await run(r, [name]);
      expect(results[0]).toMatchObject({ outcome: 'unsupported', originalName: name, message: 'This version can only add PDF files.' });
      expect(r.calls.some((call) => call.startsWith('discard') || call.startsWith('open'))).toBe(false);
    }
  });

  it('a file called .PDF in capitals that is not a PDF gets the damaged sentence too', async () => {
    const r = rig({ 'BID SET.PDF': { add: { ok: false, reason: 'unsupported', detail: 'not a PDF' } } });
    const { results } = await run(r, ['BID SET.PDF']);
    expect(results[0]).toMatchObject({ outcome: 'damaged', message: 'This file is damaged or is not a PDF, so it could not be added.' });
  });

  it('a thumbnail that cannot be written fails the file and removes its copy', async () => {
    const r = rig({ 'x.pdf': {} });
    (r.ctx.platform.thumbs as { write: unknown }).write = () => Promise.reject(new Error('thumbs.write: the thumbnail exists already'));
    const { results } = await run(r, ['x.pdf']);
    expect(results[0]).toMatchObject({ outcome: 'failed', message: 'This file could not be added: thumbs.write: the thumbnail exists already.' });
    expect(r.calls.at(-1)).toBe('discard S0000000000a.pdf');
    expect(r.calls.some((call) => call.startsWith('unthumb'))).toBe(false);
  });

  it('names the outcome of an error by what it is', () => {
    expect(refusal('a.pdf', new WorkerTimeout('open')).outcome).toBe('not-responding');
    expect(refusal('a.pdf', new WorkerFailure('password', 'x')).outcome).toBe('password');
    expect(refusal('a.pdf', new WorkerFailure('damaged', 'x')).outcome).toBe('damaged');
    expect(refusal('a.pdf', new WorkerFailure('too-large', 'x')).outcome).toBe('too-large');
    expect(refusal('a.pdf', new WorkerFailure('source-missing', 'The drawing file is not in the project folder'))).toMatchObject({ outcome: 'failed', message: 'This file could not be added: The drawing file is not in the project folder.' });
    expect(refusal('a.pdf', 'a string')).toMatchObject({ outcome: 'failed', message: 'This file could not be added: a string.' });
  });
});

describe('a batch (8.9, 8.14)', () => {
  it('one file at a time, in the order given; one bad file sinks nothing; a file is copied only when its turn comes', async () => {
    const r = rig({ 'b.pdf': { open: new WorkerFailure('damaged', 'The file is damaged or is not a PDF') } });
    const { results, progress, onFile } = await run(r, ['a.pdf', 'b.pdf', 'c.pdf']);
    expect(results.map((x) => [x.originalName, x.outcome])).toEqual([
      ['a.pdf', 'imported'],
      ['b.pdf', 'damaged'],
      ['c.pdf', 'imported'],
    ]);
    expect(onFile).toEqual(results);
    expect(r.calls).toEqual([
      'add a.pdf as S0000000000a',
      'selfTest',
      'open S0000000000a.pdf',
      'page 1 of a.pdf',
      'thumb S0000000000b',
      'close',
      'add b.pdf as S0000000000c',
      'selfTest',
      'open S0000000000c.pdf',
      'close',
      'discard S0000000000c.pdf',
      'add c.pdf as S0000000000d',
      'selfTest',
      'open S0000000000d.pdf',
      'page 1 of c.pdf',
      'thumb S0000000000e',
      'close',
    ]);
    expect(progress.map((p) => [p.fileIndex, p.fileCount, p.fileName, p.page, p.pageCount])).toEqual([
      [0, 3, 'a.pdf', 0, null],
      [0, 3, 'a.pdf', 1, 1],
      [1, 3, 'b.pdf', 0, null],
      [2, 3, 'c.pdf', 0, null],
      [2, 3, 'c.pdf', 1, 1],
    ]);
  });

  it('Stop takes effect when the page being processed has finished: the unfinished file adds nothing and its copy is removed; later files are never copied', async () => {
    const r = rig({ 'b.pdf': { pages: [page(), page(), page()] } });
    const stop = new AbortController();
    r.onPage = (file, pageIndex) => {
      if (file === 'b.pdf' && pageIndex === 0) stop.abort();
    };
    const { results, onFile } = await run(r, ['a.pdf', 'b.pdf', 'c.pdf'], countingIds(), stop.signal);
    expect(results.map((x) => [x.originalName, x.outcome])).toEqual([['a.pdf', 'imported']]);
    expect(onFile).toEqual(results);
    // Page 1 of b.pdf finished (its thumbnail was written); page 2 was never asked for.
    expect(r.calls.slice(6)).toEqual(['add b.pdf as S0000000000c', 'selfTest', 'open S0000000000c.pdf', 'page 1 of b.pdf', 'thumb S0000000000d', 'close', 'discard S0000000000c.pdf', 'unthumb S0000000000d']);
    // The thumbnail of the file that was added stays; the unfinished file's is gone.
    expect([...r.thumbs.keys()]).toEqual(['S0000000000b']);
    expect(r.calls.some((call) => call.startsWith('add c.pdf'))).toBe(false);
  });

  it('a listener that throws does not stop the import', async () => {
    const r = rig({});
    const results = await importFiles(
      r.ctx,
      PROJECT,
      picked('a.pdf'),
      countingIds(),
      () => {
        throw new Error('progress listener');
      },
      () => {
        throw new Error('file listener');
      },
    );
    expect(results.map((x) => x.outcome)).toEqual(['imported']);
    expect(r.logs.filter((l) => l.startsWith('[error]')).length).toBeGreaterThanOrEqual(2);
  });
});

describe('the sheet on screen comes first (8.2)', () => {
  it('between pages the import closes its file, lets the waiting render job run, opens the file again and goes on at the next page', async () => {
    const r = rig({ 'set.pdf': { pages: [page(), page(), page()] } });
    const render: { done: Promise<void> } = { done: Promise.resolve() };
    r.onPage = (_file, pageIndex) => {
      if (pageIndex !== 0) return;
      // A sheet is opened while page 1 is being added: its render job waits for the worker.
      render.done = r.ctx.scheduler.acquire('render').then(() => {
        r.calls.push('RENDER JOB RUNS');
        r.ctx.scheduler.release();
      });
    };
    const { results } = await run(r, ['set.pdf']);
    await render.done;
    expect(results.map((x) => x.outcome)).toEqual(['imported']);
    expect(r.calls).toEqual([
      'add set.pdf as S0000000000a',
      'selfTest',
      'open S0000000000a.pdf',
      'page 1 of set.pdf',
      'thumb S0000000000b',
      'close',
      'RENDER JOB RUNS',
      'open S0000000000a.pdf',
      'page 2 of set.pdf',
      'thumb S0000000000c',
      'page 3 of set.pdf',
      'thumb S0000000000d',
      'close',
    ]);
    const result = results[0];
    if (result?.outcome !== 'imported') throw new Error('not imported');
    expect(result.command.sheets.map((s) => s.source.pageIndex)).toEqual([0, 1, 2]);
  });
});
