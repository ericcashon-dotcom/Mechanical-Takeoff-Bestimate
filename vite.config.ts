import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { built, repoRoot } from './scripts/paths.mjs';
import { pdfjsAssetsPlugin } from './scripts/vite-pdfjs-assets.mjs';
import { buildCsp } from './src/shared/csp.ts';

const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string };

/**
 * Writes the Content-Security-Policy of src/shared/csp.ts into the built index.html as a
 * <meta> tag. The Electron program also sends it as a response header on every app://
 * response, and so does the static server of the browser tests.
 *
 * There is no dev server in this project's workflow: the page is always built and then
 * loaded from app:// (the product) or from the static test server.
 */
function cspMetaPlugin(): Plugin {
  return {
    name: 'ptk-csp-meta',
    transformIndexHtml() {
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: buildCsp() }, injectTo: 'head-prepend' }];
    },
  };
}

export default defineConfig({
  root: repoRoot,
  // Relative asset URLs: the same build works from app://renderer/ and from any static server path.
  base: './',
  // Nothing from a public/ folder is copied; every asset is imported from the sources.
  publicDir: false,
  // The pdf.js files the raster worker needs at run time (decoders, CMaps, fonts, the parse
  // worker) are copied next to the page with their manifest (docs/ARCHITECTURE.md 8.10).
  plugins: [react(), cspMetaPlugin(), pdfjsAssetsPlugin({ rendererDir: built.rendererDir })],
  // The version is compiled in (the same value main and preload get from scripts/build-main.mjs).
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  build: {
    outDir: built.rendererDir,
    emptyOutDir: true,
    // Electron 45.8.1 ships Chromium 156; nothing is transpiled for older browsers.
    target: 'chrome156',
    // Every asset stays a real file: nothing is inlined as a data: URL.
    assetsInlineLimit: 0,
    sourcemap: true,
    // The polyfill is only for browsers without <link rel=modulepreload>, and it is an inline script.
    modulePreload: { polyfill: false },
  },
  worker: { format: 'es' },
});
