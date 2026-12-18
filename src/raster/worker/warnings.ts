/**
 * Which captured pdf.js warnings mean that part of a page was left out (docs/ARCHITECTURE.md
 * 8.11 Q11): an image that failed to decode, a decoder that failed to initialise, a CMap,
 * font or colour profile that failed to load. Such a warning marks the page or block being
 * rendered; every other warning is only logged. The list is kept in this one file.
 */
export const DECODER_FAILURE_PATTERNS: readonly string[] = [
  'failed to initialize',
  'Unable to decode',
  'JBIG2',
  'JPX',
  'CCITT',
  'Unable to load',
  'fetchStandardFontData',
  'CMap',
  'ICC',
  // What pdf.js 6.5.438 says when a decoder file cannot be fetched (the withheld-folder
  // check of the Stage 1a gate: `#getWasmInstance: Error: Failed to fetch file ...`).
  'getWasmInstance',
  'Failed to fetch file',
  // What pdf.js 6.5.438 says when the CMYK colour profile could not be read ([PR Q1], the
  // `iccs/` case: "CMYK fallback: DeviceCMYK"); the word "ICC" is not in it.
  'CMYK fallback',
];

export function isDecoderFailure(warning: string): boolean {
  return DECODER_FAILURE_PATTERNS.some((pattern) => warning.includes(pattern));
}

/** The warnings of one page or block that mark it, in the order they came, without repeats. */
export function decoderFailures(warnings: readonly string[]): string[] {
  return [...new Set(warnings.filter(isDecoderFailure))];
}
