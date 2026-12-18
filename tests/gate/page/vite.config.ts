/**
 * Builds the gate's pages (this folder) into the gate's own copy of the program:
 * <tmp>/gate/dist/renderer/gate/ (scripts/build-gate.mjs runs this). Same settings as the
 * program's own page build (vite.config.ts at the root): relative addresses, nothing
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
    outDir: path.join(built.rendererDir, 'gate'),
    emptyOutDir: true,
    target: 'chrome156',
    assetsInlineLimit: 0,
    sourcemap: false,
    modulePreload: { polyfill: false },
    rollupOptions: { input: { index: path.join(here, 'index.html'), viewer: path.join(here, 'viewer.html') } },
  },
  worker: { format: 'es' },
});
