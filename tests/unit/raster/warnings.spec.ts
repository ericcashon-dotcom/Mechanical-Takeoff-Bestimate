/**
 * Which pdf.js warnings mark a page or block (docs/ARCHITECTURE.md 8.11 Q11). Each
 * withholding case of the raster spike [PR Q1] must match, and so must what the Stage 1a
 * gate and the canvas tests captured inside the pinned Electron; ordinary chatter must not.
 */
import { describe, expect, it } from 'vitest';
import { DECODER_FAILURE_PATTERNS, decoderFailures, isDecoderFailure } from '../../../src/raster/worker/warnings';

describe('decoder-failure warnings (8.11 Q11)', () => {
  it('holds the list of 8.11 Q11', () => {
    for (const pattern of ['failed to initialize', 'Unable to decode', 'JBIG2', 'JPX', 'CCITT', 'Unable to load', 'fetchStandardFontData', 'CMap', 'ICC']) expect(DECODER_FAILURE_PATTERNS).toContain(pattern);
  });

  const marks: [what: string, warning: string][] = [
    // `wasm/` withheld, as the Stage 1a gate captured it inside the pinned Electron (8.1).
    ['wasm/ withheld (gate)', 'Warning: #getWasmInstance: Error: Failed to fetch file "app://renderer/pdfjs/wasm-withheld/jbig2.wasm" with "Not Found".'],
    // `wasm/` withheld, the two messages the spike reports [PR Q1], in the form pdf.js 6.5.438 logs a failed image.
    ['wasm/ withheld: JBIG2 and G4', 'Warning: Unable to decode image "img_p0_1": "Jbig2Error: JBig2 failed to initialize".'],
    ['wasm/ withheld: JPEG 2000', 'Warning: Unable to decode image "img_p0_1": "JpxError: OpenJPEG failed to initialize".'],
    // A CMap that cannot be fetched (`cmaps/` withheld): pdf.js's fetch error, inside its font warning.
    ['cmaps/ withheld', 'Warning: loadFont - translateFont failed: "Error: Failed to fetch file "app://renderer/pdfjs/cmaps/UniJIS-UCS2-H.bcmap" with "Not Found".".'],
    // A standard font that cannot be fetched (`standard_fonts/` withheld, `useSystemFonts: false`): `warn(ex)` in fetchStandardFontData.
    ['standard_fonts/ withheld', 'Warning: Error: Failed to fetch file "app://renderer/pdfjs/standard_fonts/LiberationSans-Regular.ttf" with "Not Found".'],
    // `iccs/` withheld [PR Q1]: the CMYK profile is replaced silently but for this line.
    ['iccs/ withheld', 'Warning: CMYK fallback: DeviceCMYK'],
    ['the colour-management decoder missing', 'Warning: ICCBased color space: "CompileError: WebAssembly.Module()".'],
    // What the canvas tests captured for a scan whose image data was damaged, with the parse worker's prefix.
    ['a damaged JBIG2 image', '[parse] Warning: Unable to decode image "img_p0_1": "Jbig2Error: Unknown error".'],
    ['a damaged JPEG 2000 image', '[parse] Warning: Unable to decode image "img_p0_1": "JpxError: Unknown format".'],
    ['a damaged CCITT strip', 'Warning: Unable to decode image "img_p0_3": "FormatError: CCITTFaxDecode failed".'],
  ];
  for (const [what, warning] of marks) {
    it(`marks the page: ${what}`, () => {
      expect(isDecoderFailure(warning)).toBe(true);
    });
  }

  it('only logs what is not a decoder failure', () => {
    for (const warning of [
      'Warning: PDFImage - using the Width/Height of the image data, rather than the image dictionary.',
      'Warning: Indexing all PDF objects',
      'Warning: TT: undefined function: 32',
      'Warning: a ranged read of the drawing file failed: TypeError: Failed to fetch',
      'Warning: Badly formatted number: minus sign in the middle',
    ]) {
      expect(isDecoderFailure(warning), warning).toBe(false);
    }
  });

  it('gives each failure once, in the order they came', () => {
    const jbig = 'Warning: Unable to decode image "img_p0_1": "Jbig2Error: Unknown error".';
    const font = 'Warning: Error: Failed to fetch file "app://renderer/pdfjs/standard_fonts/FoxitSerif.pfb" with "Not Found".';
    expect(decoderFailures([jbig, 'Warning: Indexing all PDF objects', font, jbig])).toEqual([jbig, font]);
    expect(decoderFailures([])).toEqual([]);
  });
});
