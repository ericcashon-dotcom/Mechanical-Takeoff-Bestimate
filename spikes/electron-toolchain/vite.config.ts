import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { buildCsp } from './src/shared/csp.ts';

/**
 * Writes the Content-Security-Policy into index.html.
 * Production build: the strict policy from src/shared/csp.ts.
 * Dev server: a relaxed policy, because Vite's dev client needs a WebSocket (HMR) and
 * @vitejs/plugin-react injects an inline preamble script. Dev mode never ships.
 */
function cspMetaPlugin(): Plugin {
  let isBuild = false;
  return {
    name: 'pt-csp-meta',
    configResolved(config) {
      isBuild = config.command === 'build';
    },
    transformIndexHtml() {
      const content = isBuild
        ? buildCsp()
        : "default-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' data: blob: ptfile: ptsrc: ws://localhost:* http://localhost:*";
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content }, injectTo: 'head-prepend' }];
    },
  };
}

export default defineConfig({
  root: 'src/renderer',
  // Relative asset URLs: the same build works from file://, from app://renderer/ and from
  // any dev/preview server path.
  base: './',
  plugins: [react(), cspMetaPlugin()],
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
    // Electron 45 ships Chromium 156; no need to transpile for old browsers.
    target: 'chrome156',
    // Keep every asset a real file: nothing is inlined as a data: URL.
    assetsInlineLimit: 0,
    sourcemap: true,
    // The polyfill is only for browsers without <link rel=modulepreload>.
    modulePreload: { polyfill: false },
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
