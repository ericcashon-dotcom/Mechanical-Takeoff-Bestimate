/**
 * Builds the canvas tests' pages (this folder: index.html for the raster pipeline alone,
 * engine.html for the canvas engine and the tools on top of it) into the tests' own copy of the program:
 * <tmp>/canvas/dist/renderer/canvas/ (scripts/build-canvas.mjs runs this). Same settings as
 * the program's own page build (vite.config.ts at the root): relative addresses, nothing
 * inlined, module workers, no transpiling below the pinned Chromium.
 */
import path from 'node:path';
import { defineConfig } from 'vite';
import { built } from '../../../scripts/paths.mjs';

const here = import.meta.dirname;

export default defineConfig({
  root: here,
  base: './',
  publicDir: false,
  build: {
    outDir: path.join(built.rendererDir, 'canvas'),
    emptyOutDir: true,
    target: 'chrome156',
    assetsInlineLimit: 0,
    sourcemap: false,
    modulePreload: { polyfill: false },
    rollupOptions: { input: { index: path.join(here, 'index.html'), engine: path.join(here, 'engine.html') } },
  },
  worker: { format: 'es' },
});
