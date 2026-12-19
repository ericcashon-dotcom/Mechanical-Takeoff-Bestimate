/**
 * The seam between "Add files…" and the import (docs/ARCHITECTURE.md 8.9 and 8.14). The
 * session picks the files through the platform and hands the tokens to a `FileImporter`;
 * the raster service's `importFiles` has exactly this shape, so it is wired in as it is.
 *
 * `createCopyOnlyImporter` is a stand-in for tests of saving and reopening that run without
 * the rasterizer: it does step 1 of the import (the copy) and nothing after it. It is
 * reachable only through the test hook and must never be the importer of the real program.
 */
import type { IdGenerator, ImportSheetsArgs } from '../core/index';
import type { PickedFile, Platform, ProjectHandle } from '../platform/types';

/** As `ImportProgress` in docs/ARCHITECTURE.md 8.14. */
export interface ImportProgress {
  /** 0-based position of the file in this batch. */
  readonly fileIndex: number;
  readonly fileCount: number;
  /** The original name, for display. */
  readonly fileName: string;
  /** 1-based page being processed; 0 while the file is being opened. */
  readonly page: number;
  /** null until the file is open. */
  readonly pageCount: number | null;
}

/** The part of `FileImportResult` (8.14) the session needs. */
export type FileImportOutcome =
  | { readonly outcome: 'imported'; readonly originalName: string; readonly command: ImportSheetsArgs }
  | {
      readonly outcome: 'password' | 'damaged' | 'unsupported' | 'too-large' | 'pixels-not-square' | 'not-responding' | 'program-damaged' | 'could-not-copy' | 'failed';
      readonly originalName: string;
      readonly message: string;
      readonly detail?: string;
    };

export interface FileImporter {
  importFiles(
    project: ProjectHandle,
    files: readonly PickedFile[],
    ids: IdGenerator,
    onProgress: (progress: ImportProgress) => void,
    onFile: (result: FileImportOutcome) => void,
    signal?: AbortSignal,
  ): Promise<FileImportOutcome[]>;
}

/** The outcomes of a file that was not added. */
export type NotAddedOutcome = Exclude<FileImportOutcome, { outcome: 'imported' }>;

/**
 * The sentences of the table in docs/ARCHITECTURE.md 8.9 ("Per-file results") that are
 * fixed text. For these outcomes the notice shows the table's words whatever the import
 * reported; the other outcomes carry text that only the import knows (the file type that is
 * not supported, the size, the operating system's reason), so their message is shown as it
 * came.
 */
export const NOT_ADDED_SENTENCES: Readonly<Partial<Record<NotAddedOutcome['outcome'], string>>> = {
  password: 'This PDF is locked with a password. Open it in your PDF program, save a copy without the password, and add that copy.',
  damaged: 'This file is damaged or is not a PDF, so it could not be added.',
  'not-responding': 'The drawing could not be opened (the program did not respond). Try again; if it keeps happening, reinstall Pipe Takeoff.',
  'program-damaged': 'Pipe Takeoff is damaged and cannot show scanned drawings. Please reinstall it.',
};

/** Where the table's wording for `failed` starts. */
const FAILED_PREFIX = 'This file could not be added';

/** The notice for a file that was not added: the file's name, then the reason in the words of the 8.9 table. */
export function fileNotAddedText(result: NotAddedOutcome): string {
  const fixed = NOT_ADDED_SENTENCES[result.outcome];
  let sentence = fixed ?? result.message.trim();
  if (sentence === '') sentence = `${FAILED_PREFIX}.`;
  else if (result.outcome === 'failed' && !sentence.startsWith(FAILED_PREFIX)) sentence = `${FAILED_PREFIX}: ${sentence}${/[.!?]$/.test(sentence) ? '' : '.'}`;
  return `${result.originalName}: ${sentence}`;
}

/**
 * FOR TESTS ONLY. Copies each file into the project and answers with a command that adds
 * the source and no sheet. It cannot know how many pages a file has, so it writes 1.
 */
export function createCopyOnlyImporter(platform: Platform, now: () => Date = () => new Date()): FileImporter {
  return {
    async importFiles(project, files, ids, onProgress, onFile) {
      const results: FileImportOutcome[] = [];
      for (const [fileIndex, picked] of files.entries()) {
        onProgress({ fileIndex, fileCount: files.length, fileName: picked.name, page: 0, pageCount: null });
        const id = ids();
        const added = await platform.sources.add(project, picked, id);
        const result: FileImportOutcome = added.ok
          ? {
              outcome: 'imported',
              originalName: picked.name,
              command: {
                sources: [{ id, kind: added.kind, file: added.file, originalName: picked.name, byteLength: added.byteLength, sha256: added.sha256, pageCount: 1, importedAt: now().toISOString() }],
                sheets: [],
              },
            }
          : { outcome: added.reason, originalName: picked.name, message: added.detail ?? (added.reason === 'unsupported' ? 'This file type cannot be added.' : 'The file could not be copied into the project.') };
        results.push(result);
        onFile(result);
      }
      return results;
    },
  };
}
