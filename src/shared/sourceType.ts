/**
 * Which kind of drawing file a file is, decided from its first bytes and never from its
 * name (docs/ARCHITECTURE.md 8.9, "What can be imported"):
 *
 *   `%PDF-` within the first 1024 bytes   PDF
 *   the PNG signature                      PNG
 *   `FF D8 FF`                             JPEG
 *   `II*\0` or `MM\0*`                     TIFF
 *
 * Anything else is unsupported. `sources.add` reads these bytes itself (main in the
 * program, the browser backend from the bytes it holds), refuses what it may not add before
 * anything is copied, and names the copy `<sourceId>.<ext>` from the answer.
 *
 * This file must stay free of DOM and Node APIs: main and the page both use it.
 */

/** How many bytes from the start of a file decide its type. */
export const SNIFF_BYTES = 1024;

export type SniffedSource =
  | { readonly kind: 'pdf'; readonly ext: 'pdf' }
  | { readonly kind: 'image'; readonly ext: 'png' | 'jpg' }
  | { readonly kind: 'tiff'; readonly ext: 'tif' };

/**
 * The kinds `sources.add` copies in this build. The bare slice adds PDF files only
 * (docs/PLAN.md stage 1b); image and TIFF import come later in Phase 1, and until then a
 * PNG, JPEG or TIFF is refused as unsupported before it is copied.
 */
export const ADDABLE_SOURCE_KINDS: readonly SniffedSource['kind'][] = ['pdf'];

/** What a file that is not added is told in the bare slice (docs/PLAN.md stage 1b). */
export const ONLY_PDF_MESSAGE = 'This version can only add PDF files.';

const PDF_MARK = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_START = [0xff, 0xd8, 0xff];
const TIFF_LITTLE = [0x49, 0x49, 0x2a, 0x00]; // II*\0
const TIFF_BIG = [0x4d, 0x4d, 0x00, 0x2a]; // MM\0*

function hasAt(bytes: Uint8Array, at: number, mark: readonly number[]): boolean {
  if (at + mark.length > bytes.length) return false;
  for (let i = 0; i < mark.length; i++) if (bytes[at + i] !== mark[i]) return false;
  return true;
}

/**
 * The type of a file from its first bytes, or null when they match no supported type. Only
 * the first `SNIFF_BYTES` bytes are looked at, however many are given.
 */
export function sniffSourceType(firstBytes: Uint8Array): SniffedSource | null {
  const bytes = firstBytes.length > SNIFF_BYTES ? firstBytes.subarray(0, SNIFF_BYTES) : firstBytes;
  if (hasAt(bytes, 0, PNG_SIGNATURE)) return { kind: 'image', ext: 'png' };
  if (hasAt(bytes, 0, JPEG_START)) return { kind: 'image', ext: 'jpg' };
  if (hasAt(bytes, 0, TIFF_LITTLE) || hasAt(bytes, 0, TIFF_BIG)) return { kind: 'tiff', ext: 'tif' };
  // A PDF may have junk before its header; the mark must START within the first 1024 bytes
  // and be whole inside them.
  for (let at = 0; at + PDF_MARK.length <= bytes.length; at++) if (hasAt(bytes, at, PDF_MARK)) return { kind: 'pdf', ext: 'pdf' };
  return null;
}

/** True when two byte runs are equal. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
