import path from 'node:path';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import boundaries from '../../../scripts/eslint-boundaries.mjs';
import { repoRoot } from '../../../scripts/paths.mjs';

/**
 * The dependency rule of docs/ARCHITECTURE.md section 3 is enforced by lint. This test
 * proves the enforcement itself: sample text that breaks the rule is reported, sample text
 * that follows it is not, and the repository's real lint configuration has the rules on.
 */
const srcDir = path.join(repoRoot, 'src');

function lint(file: string, code: string): string[] {
  const linter = new Linter({ configType: 'flat', cwd: repoRoot });
  const messages = linter.verify(
    code,
    [
      {
        files: ['**/*.{ts,tsx}'],
        languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { boundaries },
        rules: { 'boundaries/imports': ['error', { srcDir }], 'boundaries/native-api': 'error' },
      },
    ],
    { filename: path.join(repoRoot, file) },
  );
  const fatal = messages.find((m) => m.fatal === true);
  if (fatal) throw new Error(`the sample did not parse: ${fatal.message}`);
  return messages.map((m) => `${m.ruleId ?? ''}: ${m.message}`);
}

describe('boundaries/imports', () => {
  const allowed: [string, string][] = [
    ['src/core/sample.ts', "import { produce } from 'immer'; import { x } from './geometry';"],
    ['src/shared/sample.ts', "import type { Id } from '../core/index';"],
    ['src/main/sample.ts', "import { app } from 'electron'; import fs from 'node:fs'; import { IPC } from '../shared/ipc'; import { isValidId } from '../core/index';"],
    ['src/preload/sample.ts', "import { contextBridge } from 'electron'; import { IPC } from '../shared/ipc';"],
    ['src/platform/sample.ts', "import { IPC } from '../shared/ipc'; import type { Id } from '../core/index';"],
    ['src/engine/sample.ts', "import type { Platform } from '../platform/types'; import type { Id } from '../core/index'; import { hidesTakeoff } from '../raster/api';"],
    ['src/engine/tools/sample.ts', "import type { Id } from '../../core/index'; import type { ToolPointerEvent } from '../input';"],
    ['src/raster/sample.ts', "import type { Platform } from '../platform/types';"],
    ['src/ui/home/Sample.tsx', "import { useState } from 'react'; import { usePlatform } from '../../app/context'; import type { Platform } from '../../platform/types'; import { Button } from '../common/Button'; import type { Id } from '../../core/index';"],
    ['src/app/sample.tsx', "import { createRoot } from 'react-dom/client'; import { App } from '../ui/App'; import { createBrowserPlatform } from '../platform/browser'; import { TEST_SWITCH } from '../shared/identity'; import '../ui/styles/base.css';"],
  ];
  it.each(allowed)('%s: what section 3 allows is not reported', (file, code) => {
    expect(lint(file, code)).toEqual([]);
  });

  const forbidden: [string, string, string, RegExp][] = [
    ['core imports another folder', 'src/core/sample.ts', "import { IPC } from '../shared/ipc';", /'core' must not import from 'shared'/],
    ['core imports a package other than immer', 'src/core/sample.ts', "import React from 'react';", /'core' must not import the package 'react'/],
    ['core imports a Node module', 'src/core/sample.ts', "import fs from 'node:fs';", /must not import the package 'node:fs'/],
    ['shared imports main', 'src/shared/sample.ts', "import { x } from '../main/log';", /'shared' must not import from 'main'/],
    ['shared imports a Node module', 'src/shared/sample.ts', "import path from 'node:path';", /must not import the package 'node:path'/],
    ['main imports the page', 'src/main/sample.ts', "import { App } from '../ui/App';", /'main' must not import from 'ui'/],
    ['main imports the platform seam', 'src/main/sample.ts', "import type { Platform } from '../platform/types';", /'main' must not import from 'platform'/],
    ['main imports React', 'src/main/sample.ts', "import React from 'react';", /must not import the package 'react'/],
    ['preload imports a Node module', 'src/preload/sample.ts', "import fs from 'node:fs';", /'preload' must not import the package 'node:fs'/],
    ['preload imports main', 'src/preload/sample.ts', "import { x } from '../main/library';", /'preload' must not import from 'main'/],
    ['platform imports electron', 'src/platform/sample.ts', "import { ipcRenderer } from 'electron';", /'platform' must not import the package 'electron'/],
    ['platform imports ui', 'src/platform/sample.ts', "import { App } from '../ui/App';", /'platform' must not import from 'ui'/],
    ['ui imports a backend', 'src/ui/home/Sample.tsx', "import { createElectronPlatform } from '../../platform/electron';", /'ui' may import from 'platform' only src\/platform\/types/],
    ['ui imports the browser backend', 'src/ui/Sample.tsx', "import { createBrowserPlatform } from '../platform/browser';", /only src\/platform\/types/],
    ['ui imports shared', 'src/ui/Sample.tsx', "import { IPC } from '../shared/ipc';", /'ui' must not import from 'shared'/],
    ['ui imports main', 'src/ui/Sample.tsx', "import { x } from '../main/library';", /'ui' must not import from 'main'/],
    ['ui imports app start-up', 'src/ui/Sample.tsx', "import { choosePlatform } from '../app/platform';", /'ui' may import from 'app' only src\/app\/context/],
    ['ui imports electron', 'src/ui/Sample.tsx', "import { ipcRenderer } from 'electron';", /must not import the package 'electron'/],
    ['ui imports a UI library', 'src/ui/Sample.tsx', "import { Button } from '@mui/material';", /must not import the package '@mui\/material'/],
    ['ui imports a Node module without the prefix', 'src/ui/Sample.tsx', "import fs from 'fs';", /must not import the package 'fs'/],
    ['ui reaches into the core', 'src/ui/Sample.tsx', "import { isValidId } from '../core/ids';", /Import the core through src\/core\/index\.ts/],
    ['engine imports ui', 'src/engine/sample.ts', "import { App } from '../ui/App';", /'engine' must not import from 'ui'/],
    ['engine imports a backend', 'src/engine/sample.ts', "import { x } from '../platform/electron';", /only src\/platform\/types/],
    ['engine reaches into raster past its api', 'src/engine/sample.ts', "import { RasterServiceImpl } from '../raster/service';", /'engine' may import from 'raster' only src\/raster\/api/],
    ['raster imports the engine', 'src/raster/sample.ts', "import { createEngine } from '../engine/api';", /'raster' must not import from 'engine'/],
    ['raster imports main', 'src/raster/sample.ts', "import { x } from '../main/library';", /'raster' must not import from 'main'/],
    ['app imports main', 'src/app/sample.ts', "import { x } from '../main/library';", /'app' must not import from 'main'/],
    ['app imports electron', 'src/app/sample.ts', "import { ipcRenderer } from 'electron';", /must not import the package 'electron'/],
    ['a re-export counts', 'src/ui/Sample.tsx', "export { IPC } from '../shared/ipc';", /'ui' must not import from 'shared'/],
    ['an export-all counts', 'src/ui/Sample.tsx', "export * from '../main/library';", /'ui' must not import from 'main'/],
    ['a dynamic import counts', 'src/ui/Sample.tsx', "export const load = () => import('../main/library');", /'ui' must not import from 'main'/],
    ['a require counts', 'src/ui/Sample.tsx', "const fs = require('node:fs'); export { fs };", /must not import the package 'node:fs'/],
    ['an import-equals counts', 'src/ui/Sample.tsx', "import fs = require('node:fs'); export { fs };", /must not import the package 'node:fs'/],
    ['a type-only import counts', 'src/ui/Sample.tsx', "import type { Library } from '../main/library'; export type L = Library;", /'ui' must not import from 'main'/],
    ['a file outside src', 'src/ui/Sample.tsx', "import { repoRoot } from '../../scripts/paths.mjs';", /it is outside src\//],
  ];
  it.each(forbidden)('%s is reported', (_what, file, code, message) => {
    const found = lint(file, code);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^boundaries\/imports: /);
    expect(found[0]).toMatch(message);
  });
});

describe('boundaries/native-api', () => {
  it.each([
    ['window.ptkNative', 'export const x = window.ptkNative;'],
    ['globalThis.ptkNative', 'export const x = globalThis.ptkNative;'],
    ['a bare ptkNative', 'export const x = ptkNative.testMode;'],
    ["window['ptkNative']", "export const x = window['ptkNative'];"],
  ])('%s outside the platform backend is reported', (_what, code) => {
    const found = lint('src/ui/Sample.tsx', code);
    expect(found.length).toBeGreaterThanOrEqual(1);
    expect(found.every((m) => m.startsWith('boundaries/native-api: '))).toBe(true);
  });

  it('does not report an unrelated name', () => {
    expect(lint('src/ui/Sample.tsx', 'export const x = window.innerWidth; const ptk = 1; export { ptk };')).toEqual([]);
  });
});

describe('the repository’s lint configuration', () => {
  it('has both rules on as errors for page and main code, and exempts only the files that define the bridge', async () => {
    const eslint = new ESLint({ cwd: repoRoot });
    const severity = async (file: string, rule: string): Promise<unknown> => {
      const config = (await eslint.calculateConfigForFile(path.join(repoRoot, file))) as { rules?: Record<string, unknown[]> };
      return config.rules?.[rule]?.[0];
    };
    for (const file of ['src/ui/App.tsx', 'src/main/main.ts', 'src/app/main.tsx', 'src/shared/ipc.ts', 'src/platform/browser.ts', 'src/core/index.ts', 'src/preload/preload.ts']) {
      expect(await severity(file, 'boundaries/imports'), file).toBe(2);
    }
    for (const file of ['src/ui/App.tsx', 'src/main/main.ts', 'src/app/main.tsx', 'src/platform/browser.ts', 'src/core/index.ts']) {
      expect(await severity(file, 'boundaries/native-api'), file).toBe(2);
    }
    for (const file of ['src/platform/electron.ts', 'src/preload/preload.ts', 'src/shared/identity.ts']) {
      expect(await severity(file, 'boundaries/native-api'), file).toBeUndefined();
    }
  });
});
