// Guards the first rule of src/core: it is pure. It may import only its own
// files and `immer`, and it may not reach for a clock, for the built-in random
// function or for the machine's locale.
//
// DOM and Node APIs are already kept out by the compiler: `npm run typecheck`
// checks the core against tsconfig.core.json, which has neither. This test
// covers what the compiler cannot see, because these are part of the plain
// ECMAScript library: other packages, Math.random, the clock and
// locale-dependent formatting.
//
// The sources are parsed with the TypeScript compiler API, so words inside
// comments and strings do not count. Colocated test files (*.test.ts) are not
// checked: tests may use anything.
//
// This file also proves that the runner collects tests/unit/**/*.spec.ts.

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const coreDir = join(repoRoot, 'src', 'core');

/** Packages the core may import. */
const ALLOWED_PACKAGES = ['immer'];

/** `object.property` expressions that are never allowed in the core. */
const FORBIDDEN_MEMBERS = ['Math.random', 'Date.now', 'performance.now'];

/** The modules docs/core-notes.md names, plus the index. All of them must be among the files checked. */
const CORE_MODULES = [
  'commands.ts',
  'derive.ts',
  'errors.ts',
  'geometry.ts',
  'ids.ts',
  'index.ts',
  'model.ts',
  'projectFile.ts',
  'scale.ts',
  'store.ts',
  'tiles.ts',
  'units.ts',
  'view.ts',
];

/** Every non-test `.ts` file under `dir`, as paths relative to `dir` with forward slashes, sorted. */
function listSourceFiles(dir: string, prefix = ''): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) files.push(...listSourceFiles(join(dir, entry.name), `${name}/`));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) files.push(name);
  }
  return files.sort();
}

/** The reason an import of `specifier` is not allowed, or null when it is. */
function importProblem(specifier: string): string | null {
  if (ALLOWED_PACKAGES.includes(specifier)) return null;
  // A file of the core itself: './name' or './folder/name', never a path that climbs out with '..'.
  if (specifier.startsWith('./') && !specifier.split('/').includes('..')) return null;
  return `imports '${specifier}'`;
}

/** Every purity violation in one source text, as `name:line what`, in source order. */
function findViolations(name: string, text: string): string[] {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.ES2022, true);
  const violations: string[] = [];
  const report = (node: ts.Node, what: string): void => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    violations.push(`${name}:${line + 1} ${what}`);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      // `import ... from 'x'`, `import 'x'`, `export ... from 'x'` (type-only forms included).
      if (node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
        const problem = importProblem(node.moduleSpecifier.text);
        if (problem !== null) report(node, problem);
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      report(node, 'uses import = require()');
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) report(node, 'uses a dynamic import()');
      else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') report(node, 'uses require()');
      else if (ts.isIdentifier(node.expression) && node.expression.text === 'Date') report(node, 'calls Date() (reads the clock)');
    } else if (ts.isNewExpression(node)) {
      const hasArguments = node.arguments !== undefined && node.arguments.length > 0;
      if (ts.isIdentifier(node.expression) && node.expression.text === 'Date' && !hasArguments) {
        report(node, 'calls new Date() without arguments (reads the clock)');
      }
    } else if (ts.isPropertyAccessExpression(node)) {
      const member = `${node.expression.getText(source)}.${node.name.text}`;
      if (FORBIDDEN_MEMBERS.includes(member)) report(node, `uses ${member}`);
      else if (node.name.text.startsWith('toLocale') || node.name.text === 'localeCompare') {
        report(node, `uses ${node.name.text} (depends on the machine's locale)`);
      }
    } else if (ts.isIdentifier(node) && node.text === 'Intl') {
      report(node, "uses Intl (depends on the machine's locale)");
    }
    ts.forEachChild(node, visit);
  };

  visit(source);
  return violations;
}

describe('the purity check', () => {
  it('notices every kind of violation, and ignores comments and strings', () => {
    const sample = [
      /*  1 */ "import { readFileSync } from 'node:fs';",
      /*  2 */ "import { produce } from 'immer';",
      /*  3 */ "import type { Thing } from '../engine/thing';",
      /*  4 */ "export { other } from 'lodash';",
      /*  5 */ "import { fine } from './model';",
      /*  6 */ 'const a = Math.random();',
      /*  7 */ 'const b = Date.now();',
      /*  8 */ 'const c = new Date();',
      /*  9 */ 'const d = new Date(0);',
      /* 10 */ 'const e = (1234.5).toLocaleString();',
      /* 11 */ "const f = 'a'.localeCompare('b');",
      /* 12 */ 'const g = new Intl.NumberFormat();',
      /* 13 */ "const h = import('./lazy');",
      /* 14 */ "const i = require('fs');",
      /* 15 */ 'const j = Date();',
      /* 16 */ 'const k = performance.now();',
      /* 17 */ '// Math.random() and Date.now() in a comment are fine',
      /* 18 */ "const l = 'new Date() in a string is fine';",
      /* 19 */ "import './sub/../../outside';",
    ].join('\n');
    expect(findViolations('sample.ts', sample)).toEqual([
      "sample.ts:1 imports 'node:fs'",
      "sample.ts:3 imports '../engine/thing'",
      "sample.ts:4 imports 'lodash'",
      'sample.ts:6 uses Math.random',
      'sample.ts:7 uses Date.now',
      'sample.ts:8 calls new Date() without arguments (reads the clock)',
      "sample.ts:10 uses toLocaleString (depends on the machine's locale)",
      "sample.ts:11 uses localeCompare (depends on the machine's locale)",
      "sample.ts:12 uses Intl (depends on the machine's locale)",
      'sample.ts:13 uses a dynamic import()',
      'sample.ts:14 uses require()',
      'sample.ts:15 calls Date() (reads the clock)',
      'sample.ts:16 uses performance.now',
      "sample.ts:19 imports './sub/../../outside'",
    ]);
  });
});

describe('src/core is pure', () => {
  const files = listSourceFiles(coreDir);

  it('the check covers every module named in docs/core-notes.md', () => {
    expect(files).toEqual(expect.arrayContaining(CORE_MODULES));
  });

  it('imports only its own files and immer; uses no clock, no Math.random and no locale', () => {
    const violations = files.flatMap((file) =>
      findViolations(`src/core/${file}`, readFileSync(join(coreDir, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });
});
