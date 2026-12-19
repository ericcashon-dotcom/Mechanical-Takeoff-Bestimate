/**
 * The `getDocument` options of docs/ARCHITECTURE.md 8.10, as one object (the unit test 8.10
 * asks for): what is pinned, and what must never be set (8.11 Q4).
 */
import { describe, expect, it } from 'vitest';
import { pdfDocumentOptions } from '../../../src/raster/worker/pdfOptions';

describe('the options pdf.js is opened with (8.10)', () => {
  const options = pdfDocumentOptions('app://renderer');

  it('is exactly this object', () => {
    expect(options).toEqual({
      wasmUrl: 'app://renderer/pdfjs/wasm/',
      cMapUrl: 'app://renderer/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: 'app://renderer/pdfjs/standard_fonts/',
      iccUrl: 'app://renderer/pdfjs/iccs/',
      useSystemFonts: false,
      useWorkerFetch: true,
      disableStream: true,
      disableAutoFetch: true,
      canvasMaxAreaInBytes: 4 * 268435456,
      verbosity: 1,
      isEvalSupported: false,
      enableXfa: false,
    });
  });

  it('gives the four folders as text with a trailing slash: pdf.js takes anything else as "no folder", silently (8.1)', () => {
    for (const key of ['wasmUrl', 'cMapUrl', 'standardFontDataUrl', 'iccUrl'] as const) {
      expect(typeof options[key]).toBe('string');
      expect(options[key].endsWith('/')).toBe(true);
      expect(options[key].startsWith('app://renderer/pdfjs/')).toBe(true);
    }
  });

  it('never sets maxImageSize, which would remove an image silently (8.11 Q4)', () => {
    expect(Object.keys(options)).not.toContain('maxImageSize');
  });

  it('never points outside the origin it was given (rule 4: no network)', () => {
    const elsewhere = pdfDocumentOptions('http://127.0.0.1:49152');
    for (const key of ['wasmUrl', 'cMapUrl', 'standardFontDataUrl', 'iccUrl'] as const) expect(elsewhere[key].startsWith('http://127.0.0.1:49152/pdfjs/')).toBe(true);
  });

  it('pins the image-area limit so that it is 268,435,456 pixels once pdf.js has divided the bytes by four', () => {
    // pdf.js: `MAX_AREA = canvasMaxAreaInBytes >> 2` (a 32-bit shift: the value must stay below 2^31).
    expect(options.canvasMaxAreaInBytes).toBeLessThan(2 ** 31);
    expect(options.canvasMaxAreaInBytes >> 2).toBe(268_435_456);
  });

  it('turns script evaluation and forms off, and keeps warnings on (8.11 Q11 depends on them)', () => {
    expect(options.isEvalSupported).toBe(false);
    expect(options.enableXfa).toBe(false);
    expect(options.verbosity).toBe(1);
  });
});
