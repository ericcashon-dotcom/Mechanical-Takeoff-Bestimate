import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import path from 'node:path';
import tseslint from 'typescript-eslint';
import boundaries from './scripts/eslint-boundaries.mjs';

const srcDir = path.join(import.meta.dirname, 'src');

const nodeGlobals = {
  process: 'readonly',
  console: 'readonly',
  performance: 'readonly',
  URL: 'readonly',
  Buffer: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  fetch: 'readonly',
  AbortSignal: 'readonly',
};

/** Type-aware rules (no-floating-promises etc.) need the TypeScript program. */
const parserOptions = { projectService: true, tsconfigRootDir: import.meta.dirname };

/** The rules no file may break. */
const mustHold = {
  // An un-awaited save is exactly the bug this project cannot afford.
  '@typescript-eslint/no-floating-promises': 'error',
  '@typescript-eslint/no-misused-promises': 'error',
  '@typescript-eslint/consistent-type-imports': 'error',
  // "total += await write()" with several writers loses updates.
  'require-atomic-updates': 'error',
};

const coreFiles = ['src/core/**/*.ts', 'tests/unit/core/**/*.ts', 'tests/unit/core-purity.spec.ts'];

export default defineConfig(
  // Build output and scratch folders; the spikes keep their own configuration.
  // tests/gate/page/viewer/*.js is a copy of the viewer spike's code, kept as the spike wrote it
  // (docs/dev-notes.md, "The Stage 1a gate").
  globalIgnores(['dist/', 'out/', 'release/', 'tmp/', 'node_modules/', 'spikes/', 'tools/', 'test-results/', 'playwright-report/', 'tests/gate/page/viewer/*.js']),
  {
    files: ['**/*.{ts,tsx}'],
    ignores: coreFiles,
    extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: { parserOptions },
    rules: {
      ...mustHold,
      // Interfaces and classes pass their methods around as plain functions throughout
      // (stores, loggers); none of them reads `this`.
      '@typescript-eslint/unbound-method': 'off',
    },
  },
  {
    // The pure core and its tests are written and reviewed on their own (docs/core-notes.md)
    // and are not restyled from here: they get the rules that guard correctness and the
    // dependency rule below, not the style presets.
    files: coreFiles,
    plugins: { '@typescript-eslint': tseslint.plugin },
    languageOptions: { parser: tseslint.parser, parserOptions },
    rules: mustHold,
  },
  {
    // The dependency rule of docs/ARCHITECTURE.md section 3 (scripts/eslint-boundaries.mjs).
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/core/**/*.test.ts'],
    plugins: { boundaries },
    rules: { 'boundaries/imports': ['error', { srcDir }] },
  },
  {
    // window.ptkNative: defined by the preload script, named in src/shared/identity.ts and
    // read by src/platform/electron.ts. Nothing else in the program may know about it.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/platform/electron.ts', 'src/preload/**', 'src/shared/identity.ts'],
    plugins: { boundaries },
    rules: { 'boundaries/native-api': 'error' },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [js.configs.recommended],
    languageOptions: { globals: nodeGlobals },
  },
);
