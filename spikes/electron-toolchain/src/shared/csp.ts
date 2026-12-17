/**
 * Single source of truth for the Content-Security-Policy.
 *
 * Used in three places:
 *  - vite.config.ts injects it as a <meta http-equiv> tag into the built index.html
 *    (the only way to carry a CSP when the page is loaded from file://);
 *  - the main process sends it as a real response header on every app:// response
 *    (documents AND worker scripts: a worker fetched from a network-like URL is governed
 *    by the CSP delivered with its own response, not by the page's);
 *  - tests assert on it.
 *
 * What each directive is for:
 *  - default-src 'none'          nothing is allowed unless listed below
 *  - script-src 'self'           only our own bundled files; no inline, no eval
 *    'wasm-unsafe-eval'          lets WebAssembly compile (pdf.js decoders); does NOT allow JS eval
 *  - worker-src 'self'           workers only from our own bundled files (no blob: workers)
 *  - style-src 'self'            bundled CSS only (React sets styles through CSSOM, which is allowed)
 *  - img-src                     bundled images, in-memory blobs/data, and the local-file schemes
 *  - connect-src                 fetch() to our own origin and to the local-file schemes only
 *  - no http:, https:, ws:, wss: anywhere, so no remote content can load.
 */
export const LOCAL_FILE_SCHEMES = ['ptfile', 'ptsrc'] as const;

export interface CspOptions {
  /** Test-only: drop 'wasm-unsafe-eval' to prove that this is the token WebAssembly needs. */
  readonly allowWasm?: boolean;
  /** frame-ancestors is ignored (with a console warning) in <meta> CSP, so only add it for headers. */
  readonly forHeader?: boolean;
}

export function buildCsp(options: CspOptions = {}): string {
  const allowWasm = options.allowWasm ?? true;
  const local = LOCAL_FILE_SCHEMES.map((s) => `${s}:`).join(' ');
  const directives = [
    `default-src 'none'`,
    `script-src 'self'${allowWasm ? ` 'wasm-unsafe-eval'` : ''}`,
    `worker-src 'self'`,
    `style-src 'self'`,
    `img-src 'self' data: blob: ${local}`,
    `font-src 'self'`,
    `connect-src 'self' ${local}`,
    `object-src 'none'`,
    `base-uri 'none'`,
    `form-action 'none'`,
    `frame-src 'none'`,
  ];
  if (options.forHeader) directives.push(`frame-ancestors 'none'`);
  return directives.join('; ');
}
