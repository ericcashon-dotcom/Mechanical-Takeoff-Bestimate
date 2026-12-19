/**
 * The import controller (docs/ARCHITECTURE.md 8.2, 8.9): takes `PickedFile` tokens, copies
 * each file into the project through `Platform`, asks the worker to probe the copy page by
 * page, and builds ONE `importSheets` command per file. It never holds a file-system path,
 * never touches the document store (the caller dispatches the command), and works on the
 * copy from the first byte, so what was checked is what is kept.
 *
 * Bare slice (docs/PLAN.md 1b): PDF files only. A file of another kind that the platform
 * accepted is refused here as unsupported, with its copy deleted.
 */
import type { Id, IdGenerator, NewSheet, Source } from '../core/index';
import type { PickedFile, ProjectHandle } from '../platform/types';
import type { FileImportResult, ImportProgress, SheetNote } from './api';
import { IMPORT_MESSAGES, failedMessage } from './messages';
import type { ServiceContext } from './service';
import type { OpenResult } from './worker/protocol';
import { WorkerFailure, WorkerTimeout } from './workerClient';

type Refused = Exclude<FileImportResult, { outcome: 'imported' }>;

/** The file name without its last extension; the whole name when nothing is left. */
export function baseName(fileName: string): string {
  const name = fileName.trim();
  const dot = name.lastIndexOf('.');
  const base = (dot > 0 ? name.slice(0, dot) : name).trim();
  return base !== '' ? base : name !== '' ? name : 'Drawing';
}

/**
 * The name a new sheet gets (8.9 step 5): the PDF page label when present and not empty,
 * else the file name without extension, with " p. N" added for files of more than one page.
 */
export function sheetName(originalName: string, label: string | null | undefined, pageIndex: number, pageCount: number): string {
  const trimmed = typeof label === 'string' ? label.trim() : '';
  if (trimmed !== '') return trimmed;
  return pageCount > 1 ? `${baseName(originalName)} p. ${String(pageIndex + 1)}` : baseName(originalName);
}

/** The outcome of 8.9's table for an error raised while a file was being opened or probed. */
export function refusal(originalName: string, err: unknown): Refused {
  if (err instanceof WorkerTimeout) return { outcome: 'not-responding', originalName, message: IMPORT_MESSAGES['not-responding'], detail: err.message };
  if (err instanceof WorkerFailure) {
    const detail = err.detail !== undefined ? { detail: err.detail } : {};
    switch (err.kind) {
      case 'password':
        return { outcome: 'password', originalName, message: IMPORT_MESSAGES.password, ...detail };
      case 'damaged':
        return { outcome: 'damaged', originalName, message: IMPORT_MESSAGES.damaged, ...detail };
      case 'too-large':
        // The worker made the sentence: it knows the size.
        return { outcome: 'too-large', originalName, message: err.message, ...detail };
      default:
        return { outcome: 'failed', originalName, message: failedMessage(err.message), ...detail };
    }
  }
  const e = err instanceof Error ? err : new Error(String(err));
  return { outcome: 'failed', originalName, message: failedMessage(e.message), detail: e.stack ?? e.message };
}

/** Thrown inside one file's import when Stop was asked: the file adds nothing and has no result. */
class Stopped extends Error {}

export async function importFiles(
  ctx: ServiceContext,
  project: ProjectHandle,
  files: readonly PickedFile[],
  ids: IdGenerator,
  onProgress: (p: ImportProgress) => void,
  onFile: (r: FileImportResult) => void,
  signal?: AbortSignal,
): Promise<FileImportResult[]> {
  const results: FileImportResult[] = [];
  for (const [fileIndex, picked] of files.entries()) {
    if (signal?.aborted === true) break;
    const progress = (page: number, pageCount: number | null): void => {
      try {
        onProgress({ fileIndex, fileCount: files.length, fileName: picked.name, page, pageCount });
      } catch (err) {
        ctx.log('error', `the progress listener threw: ${String(err)}`);
      }
    };
    progress(0, null);
    let result: FileImportResult;
    try {
      result = await importOne(ctx, project, picked, ids, progress, signal);
    } catch (err) {
      if (err instanceof Stopped) break;
      result = refusal(picked.name, err);
    }
    if (result.outcome === 'imported') ctx.log('info', `import: "${picked.name}": ${String(result.command.sheets.length)} sheets, ${String(result.notes.length)} notes`);
    else ctx.log('warn', `import: "${picked.name}": ${result.outcome}: ${result.message}${result.detail !== undefined ? ` [${result.detail}]` : ''}`);
    results.push(result);
    try {
      onFile(result);
    } catch (err) {
      ctx.log('error', `the file listener threw: ${String(err)}`);
    }
  }
  return results;
}

async function importOne(ctx: ServiceContext, project: ProjectHandle, picked: PickedFile, ids: IdGenerator, progress: (page: number, pageCount: number | null) => void, signal: AbortSignal | undefined): Promise<FileImportResult> {
  const { platform, worker, scheduler, timeoutMs } = ctx;
  const originalName = picked.name;

  // 1. Copy. The source id is made before the copy; main names the type and the file.
  const sourceId = ids();
  const added = await platform.sources.add(project, picked, sourceId);
  if (!added.ok) {
    if (added.reason === 'unsupported') {
      // A file called .pdf that is not one is most likely a damaged or mislabelled PDF: say
      // so, rather than telling the owner this version only adds PDF files.
      if (/\.pdf$/i.test(originalName)) return { outcome: 'damaged', originalName, message: IMPORT_MESSAGES.damaged, detail: added.detail };
      return { outcome: 'unsupported', originalName, message: IMPORT_MESSAGES.unsupported, detail: added.detail };
    }
    return { outcome: 'could-not-copy', originalName, message: `"${originalName}" could not be copied into the project: ${added.detail}`, detail: added.detail };
  }
  /** The sheets whose thumbnail this file's import has written so far. */
  const thumbsWritten: Id[] = [];
  const discard = async (): Promise<void> => {
    // The copy this import has just made, and the thumbnails of its pages; no command refers to them yet.
    try {
      await platform.sources.discard(project, added.file);
    } catch (err) {
      ctx.log('warn', `import: the copy of "${originalName}" could not be removed: ${String(err)}`);
    }
    for (const sheetId of thumbsWritten) {
      try {
        await platform.thumbs.discard(project, sheetId);
      } catch (err) {
        ctx.log('warn', `import: a thumbnail of "${originalName}" could not be removed: ${String(err)}`);
      }
    }
  };

  try {
    if (added.kind !== 'pdf') return await refused({ outcome: 'unsupported', originalName, message: IMPORT_MESSAGES.unsupported, detail: `a ${added.kind} file` });

    // The self-test comes before any PDF work (8.11 Q1).
    const selfTest = await ctx.selfTest();
    if (!selfTest.ok) return await refused({ outcome: 'program-damaged', originalName, message: IMPORT_MESSAGES['program-damaged'], detail: selfTest.reason });

    const sheets: NewSheet[] = [];
    const notes: { sheetId: Id; note: SheetNote }[] = [];
    let opened: OpenResult | null = null;
    let pageCount = 0;

    const open = async (): Promise<OpenResult> => {
      const { ref, transfer } = await ctx.sourceRef(project, added.file);
      return worker.request('open', { source: ref }, timeoutMs, transfer);
    };
    const close = async (): Promise<void> => {
      try {
        await worker.request('close', undefined, timeoutMs);
      } catch {
        // a worker that was ended holds no document
      }
    };

    await scheduler.acquire('import');
    try {
      // 2 and 3. Open, count the pages, read the labels.
      opened = await open();
      pageCount = opened.pageCount;
      if (!Number.isInteger(pageCount) || pageCount < 1) throw new WorkerFailure('damaged', 'The file has no pages');

      // 4. Page by page.
      for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
        // Stop takes effect when the page being processed has finished.
        if (signal?.aborted === true) throw new Stopped();
        if (scheduler.renderWaiting()) {
          // 8.2: the sheet on screen comes first. The import closes its document, lets the
          // render job run, then opens its file again and goes on with this page.
          await close();
          scheduler.release();
          await scheduler.acquire('import');
          await open();
        }
        progress(pageIndex + 1, pageCount);
        const page = await worker.request('importPage', { pageIndex }, timeoutMs);
        for (const warning of page.warnings) ctx.log('warn', `import: "${originalName}" page ${String(pageIndex + 1)}: pdf.js: ${warning}`);
        const sheetId = ids();
        // The thumbnail is written once, here, and never replaced: it is the reference of the content check (8.5).
        await platform.thumbs.write(project, sheetId, page.thumbnail);
        thumbsWritten.push(sheetId);
        sheets.push({
          id: sheetId,
          name: sheetName(originalName, opened.labels?.[pageIndex], pageIndex, pageCount),
          source: { sourceId, pageIndex },
          raster: {
            widthPx: page.widthPx,
            heightPx: page.heightPx,
            pxPerInch: page.pxPerInch,
            pxPerPoint: page.pxPerPoint,
            orientationTag: null,
            orientationApplied: false,
            pdfPage: page.pdfPage,
          },
        });
        for (const note of page.notes) notes.push({ sheetId, note });
      }
    } finally {
      await close();
      scheduler.release();
    }

    // 5. The data of one importSheets command; the caller dispatches it.
    const source: Source = {
      id: sourceId,
      kind: 'pdf',
      file: added.file,
      originalName,
      byteLength: added.byteLength,
      sha256: added.sha256,
      pageCount,
      importedAt: new Date().toISOString(),
    };
    return { outcome: 'imported', originalName, command: { sources: [source], sheets }, notes };
  } catch (err) {
    await discard();
    if (err instanceof Stopped) throw err;
    return refusal(originalName, err);
  }

  async function refused(result: Refused): Promise<Refused> {
    await discard();
    return result;
  }
}
