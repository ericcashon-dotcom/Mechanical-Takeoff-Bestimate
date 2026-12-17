// Comparison only: builds the SAME sources (../src) with electron-vite 6.0.0.
// EV_DEFAULTS=1 leaves output format and file names at electron-vite's defaults, to record
// what a project gets out of the box; without it the config reproduces the layout of the
// plain vite + esbuild build (dist/main/main.cjs, dist/preload/preload.cjs, dist/renderer).
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import path from 'node:path';
import type { Plugin } from 'vite';
import { buildCsp } from '../src/shared/csp.ts';

const src = path.resolve(import.meta.dirname, '../src');
const defaults = process.env.EV_DEFAULTS === '1';
const out = defaults ? 'out' : 'dist';

function cspMetaPlugin(): Plugin {
  return {
    name: 'pt-csp-meta',
    apply: 'build',
    transformIndexHtml() {
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: buildCsp() }, injectTo: 'head-prepend' }];
    },
  };
}

const cjs = defaults ? {} : { rollupOptions: { output: { format: 'cjs' as const, entryFileNames: '[name].cjs' } } };

export default defineConfig({
  main: {
    build: { outDir: `${out}/main`, sourcemap: true, lib: { entry: path.join(src, 'main/main.ts') }, ...cjs },
  },
  preload: {
    // A sandboxed preload must be one self-contained CommonJS file.
    build: { outDir: `${out}/preload`, sourcemap: true, lib: { entry: path.join(src, 'preload/preload.ts') }, externalizeDeps: false, ...cjs },
  },
  renderer: {
    root: path.join(src, 'renderer'),
    plugins: [react(), cspMetaPlugin()],
    build: {
      outDir: path.resolve(import.meta.dirname, `${out}/renderer`),
      emptyOutDir: true,
      assetsInlineLimit: 0,
      sourcemap: true,
      modulePreload: { polyfill: false },
      rollupOptions: { input: path.join(src, 'renderer/index.html') },
    },
    worker: { format: 'es' },
  },
});
