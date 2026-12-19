/**
 * FOR TESTS ONLY. A stand-in for the raster service's `importFiles` (docs/ARCHITECTURE.md
 * 8.9, 8.14) that makes sheets without drawing anything, so that the screens of the
 * workspace (the sheet rail, the progress line, the notice for a file that was not added,
 * the Calibrate dialog) can be tested on both backends without the rasterizer.
 *
 * It does the real step 1 (the copy, through `Platform.sources.add`), reports progress
 * page by page as the real import does, optionally writes a thumbnail for each sheet
 * through `Platform.thumbs.write`, and answers with one `importSheets` command per file.
 * The sheets it makes are named by the rule of 8.9 (the file name without its extension,
 * with " p. N" for a file of several pages) and carry a made-up raster record: no tiles
 * exist for them, and nothing can be measured on them that a drawing would confirm.
 *
 * It is reachable only through the test hook and must never be the importer of the real
 * program.
 */
import type { Id, ImportSheetsArgs, NewSheet, SheetRaster } from '../core/index';
import type { Platform } from '../platform/types';
import type { FileImporter, FileImportOutcome, NotAddedOutcome } from './importer';

export interface StandInScript {
  /** How many pages a file of this name has. Default 1. */
  readonly pages?: Readonly<Record<string, number>>;
  /** A file of this name is not added: its copy is discarded and this is its result. */
  readonly refuse?: Readonly<Record<string, { readonly outcome: NotAddedOutcome['outcome']; readonly message: string }>>;
  /** Wait for `release()` before each page is finished, so that a test can read the progress line. */
  readonly hold?: boolean;
  /** Write a thumbnail for each sheet (true), or for the sheets of the files of these names. */
  readonly thumbnails?: boolean | readonly string[];
}

export interface StandInImporter extends FileImporter {
  /** Lets a held import go on by one page. */
  release(): void;
  /** True while the import waits for `release()`. */
  waiting(): boolean;
}

/** The raster record of a 48 x 36 inch sheet at 200 pixels per inch, as a PDF page would give it. */
export const STAND_IN_RASTER: SheetRaster = {
  widthPx: 9600,
  heightPx: 7200,
  pxPerInch: 200,
  pxPerPoint: 200 / 72,
  orientationTag: null,
  orientationApplied: false,
  pdfPage: { view: [0, 0, 3456, 2592], rotate: 0, userUnit: 1 },
};

/** The sheet name of 8.9 for a file without page labels. */
export function standInSheetName(fileName: string, page: number, pageCount: number): string {
  const dot = fileName.lastIndexOf('.');
  const stem = (dot > 0 ? fileName.slice(0, dot) : fileName).trim();
  const base = stem !== '' ? stem : 'Sheet';
  return pageCount > 1 ? `${base} p. ${String(page)}` : base;
}

export function createStandInImporter(
  platform: Platform,
  script: StandInScript,
  deps: { now?: () => Date; thumbnail?: (sheetName: string) => Promise<ArrayBuffer> } = {},
): StandInImporter {
  const now = deps.now ?? (() => new Date());
  let waiter: (() => void) | null = null;

  const held = (): Promise<void> =>
    script.hold === true
      ? new Promise<void>((resolve) => {
          waiter = resolve;
        })
      : Promise.resolve();

  return {
    release() {
      const go = waiter;
      waiter = null;
      go?.();
    },
    waiting: () => waiter !== null,

    async importFiles(project, files, ids, onProgress, onFile, signal) {
      // Asked afresh each time: the signal can be aborted while a page is held.
      const aborted = (): boolean => signal?.aborted === true;
      const results: FileImportOutcome[] = [];
      for (const [fileIndex, picked] of files.entries()) {
        if (aborted()) break;
        const progress = (page: number, pageCount: number | null): void => {
          onProgress({ fileIndex, fileCount: files.length, fileName: picked.name, page, pageCount });
        };
        progress(0, null);
        const sourceId: Id = ids();
        const added = await platform.sources.add(project, picked, sourceId);
        if (!added.ok) {
          const result: FileImportOutcome = {
            outcome: added.reason,
            originalName: picked.name,
            message: added.detail,
          };
          results.push(result);
          onFile(result);
          continue;
        }
        const refusal = script.refuse?.[picked.name];
        if (refusal !== undefined) {
          await platform.sources.discard(project, added.file);
          const result: FileImportOutcome = { outcome: refusal.outcome, originalName: picked.name, message: refusal.message };
          results.push(result);
          onFile(result);
          continue;
        }

        const pageCount = script.pages?.[picked.name] ?? 1;
        const sheets: NewSheet[] = [];
        let stopped = false;
        for (let page = 1; page <= pageCount; page++) {
          // Held before the progress is reported, so that whoever sees the line can release it.
          const released = held();
          progress(page, pageCount);
          await released;
          if (aborted()) {
            stopped = true;
            break;
          }
          const sheetId: Id = ids();
          const name = standInSheetName(picked.name, page, pageCount);
          const wanted = script.thumbnails === true || (Array.isArray(script.thumbnails) && script.thumbnails.includes(picked.name));
          if (wanted && deps.thumbnail !== undefined) await platform.thumbs.write(project, sheetId, await deps.thumbnail(name));
          sheets.push({ id: sheetId, name, source: { sourceId, pageIndex: page - 1 }, raster: STAND_IN_RASTER });
        }
        if (stopped) {
          // Stop (8.9): the unfinished file adds nothing and its copy goes.
          await platform.sources.discard(project, added.file);
          break;
        }
        const command: ImportSheetsArgs = {
          sources: [{ id: sourceId, kind: added.kind, file: added.file, originalName: picked.name, byteLength: added.byteLength, sha256: added.sha256, pageCount, importedAt: now().toISOString() }],
          sheets,
        };
        const result: FileImportOutcome = { outcome: 'imported', originalName: picked.name, command };
        results.push(result);
        onFile(result);
      }
      return results;
    },
  };
}
