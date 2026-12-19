/**
 * The `getDocument` options of docs/ARCHITECTURE.md 8.10, apart from the three that are
 * live objects (the parse worker, the source, and in a worker the canvas and filter
 * factories). Pure, so that a unit test can assert the whole object.
 *
 * - The four asset folders are TEXT, each with its trailing slash: pdfjs-dist 6.5.438 takes
 *   a folder that is not a string as "not given", without an error, and the page then
 *   renders blank (found by the Stage 1a gate, 8.1).
 * - `maxImageSize` is NOT set: it would remove an image silently (8.11 Q4).
 * - `canvasMaxAreaInBytes` is pinned so that where pdf.js down-samples an image does not
 *   depend on the machine (8.1, 8.11 Q3).
 * - `isEvalSupported: false` is passed as 8.10 says; pdfjs-dist 6.5.438 no longer has the
 *   option and ignores it. The Content-Security-Policy is what blocks `eval`.
 */
import { PDFJS_ASSET_DIR } from '../constants';

export interface PdfDocumentOptions {
  readonly wasmUrl: string;
  readonly cMapUrl: string;
  readonly cMapPacked: true;
  readonly standardFontDataUrl: string;
  readonly iccUrl: string;
  readonly useSystemFonts: false;
  readonly useWorkerFetch: true;
  readonly disableStream: true;
  readonly disableAutoFetch: true;
  readonly canvasMaxAreaInBytes: number;
  readonly verbosity: 1;
  readonly isEvalSupported: false;
  readonly enableXfa: false;
}

/** @param origin the origin the program's page is served from, e.g. `app://renderer` */
export function pdfDocumentOptions(origin: string): PdfDocumentOptions {
  const folder = (name: string): string => new URL(`/${PDFJS_ASSET_DIR}/${name}/`, origin).href;
  return {
    wasmUrl: folder('wasm'),
    cMapUrl: folder('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: folder('standard_fonts'),
    iccUrl: folder('iccs'),
    useSystemFonts: false,
    useWorkerFetch: true,
    disableStream: true,
    disableAutoFetch: true,
    canvasMaxAreaInBytes: 4 * 268435456,
    verbosity: 1,
    isEvalSupported: false,
    enableXfa: false,
  };
}
