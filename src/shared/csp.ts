/**
 * The one definition of the Content-Security-Policy (docs/ARCHITECTURE.md section 15).
 *
 * Used in three places:
 *  - the main process sends it as a real response header on every app:// response, documents
 *    AND scripts (a worker takes its policy from its own response, not from the page);
 *  - vite.config.ts writes it into the built index.html as a <meta> tag;
 *  - the static server of the browser test backend sends it as a header, so the browser run
 *    is held to the same policy.
 *
 * What each directive is for:
 *  - default-src 'none'          nothing is allowed unless listed below
 *  - script-src 'self'           only the bundled files; no inline script, no eval
 *    'wasm-unsafe-eval'          lets WebAssembly compile (the PDF decoders); does NOT allow eval
 *  - worker-src 'self'           workers only from the bundled files (no blob: workers)
 *  - style-src 'self'            bundled CSS only; no inline <style> and no style="" attribute
 *                                (styles set through the CSSOM, as React does, are allowed)
 *  - img-src                     bundled images, in-memory blobs and data, and ptk: (thumbnails)
 *  - connect-src                 fetch() to the app's own origin and to ptk: (sources, tiles)
 *  - no http:, https:, ws: or 'unsafe-inline' anywhere, so no remote content can load.
 */
// This file imports nothing, so that vite.config.ts can load it as it is.

/** The scheme of local files, `LOCAL_SCHEME` of ./identity.ts (a unit test holds the two together). */
const LOCAL_SOURCE = 'ptk:';

export interface CspOptions {
  /** frame-ancestors is ignored (with a console warning) in a <meta> policy, so it is only put in headers. */
  readonly forHeader?: boolean;
}

export function buildCsp(options: CspOptions = {}): string {
  const local = LOCAL_SOURCE;
  const directives = [
    `default-src 'none'`,
    `script-src 'self' 'wasm-unsafe-eval'`,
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
