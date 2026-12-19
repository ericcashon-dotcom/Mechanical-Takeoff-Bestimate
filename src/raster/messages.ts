/**
 * The words of the raster pipeline that reach the user: the per-file import messages of
 * docs/ARCHITECTURE.md 8.9 and the sheet messages of 8.5 and 8.11. Plain sentences, never a
 * path (docs/dev-notes.md, "Words on screen").
 */
import type { FileImportResult, RasterStatus, SheetNote } from './api';

type RefusedOutcome = Exclude<FileImportResult, { outcome: 'imported' }>['outcome'];

export const IMPORT_MESSAGES = {
  password: 'This PDF is locked with a password. Open it in your PDF program, save a copy without the password, and add that copy.',
  damaged: 'This file is damaged or is not a PDF, so it could not be added.',
  // The bare slice adds PDF files only (docs/PLAN.md 1b); with image import this becomes
  // "Pipe Takeoff can only add PDF, PNG, JPEG and TIFF files."
  unsupported: 'This version can only add PDF files.',
  'pixels-not-square': "This image's pixels are not square, so lengths would be wrong in one direction. Re-scan or re-save it with equal horizontal and vertical resolution.",
  'not-responding': 'The drawing could not be opened (the program did not respond). Try again; if it keeps happening, reinstall Pipe Takeoff.',
  'program-damaged': 'Pipe Takeoff is damaged and cannot show scanned drawings. Please reinstall it.',
} as const satisfies Partial<Record<RefusedOutcome, string>>;

export function tooLargeMessage(width: number, height: number): string {
  return `This drawing is too large to add (${String(Math.round(width))} x ${String(Math.round(height))} pixels). Save it at a lower resolution or as a PDF and add that.`;
}

export function failedMessage(message: string): string {
  return `This file could not be added: ${message}.`.replace(/\.\.$/, '.');
}

/** Block failure (8.11 Q2, Q5): the job stops and the sheet keeps its overview. */
export const BLOCK_FAILURE_MESSAGE = 'This drawing could not be drawn at full sharpness.';

/** What a note says on the sheet and in the import result (8.9, 8.11). */
export function noteMessage(note: SheetNote): string {
  switch (note.kind) {
    case 'blank-page':
      return 'Blank page?';
    case 'lowered-resolution':
      return `Shown at reduced resolution (shown at ${String(note.dpi)} DPI).`;
    case 'reduced-sharpness':
      return 'This scan is very large; it is shown at reduced sharpness. Measurements are not affected.';
    case 'orientation-not-applied':
      return 'Image orientation not applied.';
    case 'decode-warning':
      return 'Part of this drawing could not be decoded and is shown blank. Pipes in that part may be missing from the drawing as shown.';
  }
}

const HIDDEN_ENDING = 'To keep lines from landing in the wrong place, the takeoff on this sheet is hidden and cannot be changed. Nothing has been lost.';

/** The sentence the workspace shows for a status that is not `ready` or `rendering`; null for those two. */
export function statusMessage(status: RasterStatus): string | null {
  switch (status.kind) {
    case 'ready':
    case 'rendering':
      return null;
    case 'size-mismatch':
      return `This drawing now comes out at ${String(status.actual.width)} x ${String(status.actual.height)} pixels; the takeoff on it was drawn at ${String(status.recorded.width)} x ${String(status.recorded.height)}. ${HIDDEN_ENDING}`;
    case 'content-mismatch':
      return `This drawing now comes out differently from when the takeoff was drawn on it. ${HIDDEN_ENDING}`;
    case 'source-changed':
      return `The drawing file for this sheet has changed. ${HIDDEN_ENDING}`;
    case 'source-missing':
      return 'The drawing file for this sheet is missing from the project folder.';
    case 'source-unreadable':
      return `The drawing file for this sheet could not be read: ${status.reason}.`;
    case 'program-damaged':
      return IMPORT_MESSAGES['program-damaged'];
    case 'failed':
      return status.message;
  }
}
