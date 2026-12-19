// The dependency rule of docs/ARCHITECTURE.md section 3, as an ESLint rule, so that it
// cannot be broken silently:
//
//   core      imports nothing from other folders (and no package but immer)
//   shared    imports core (through its index) and nothing else
//   main      imports only shared and core; packages: electron and node: modules
//   preload   imports only shared and core; packages: electron only (it runs sandboxed)
//   platform  imports core and shared; no electron, no node: modules
//   engine, raster, ui
//             import core and platform/types; ui also the one module src/app/context,
//             through which the app hands it the platform and the session; engine also
//             the one module src/raster/api (section 9.2: "The engine imports core,
//             raster/api.ts types"; 9.14 uses its hidesTakeoff)
//   app       start-up: may import every page folder (ui, platform, engine, raster),
//             shared and core
//
// Everyone but core itself imports the core only through src/core/index.ts.
// The second rule keeps `window.ptkNative` to src/platform/electron.ts (and the preload
// script that defines it).
//
// tests/unit/tooling/boundaries.spec.ts lints sample text with these rules to prove that a
// violation is reported.
import path from 'node:path';

/** The folders of src/ that the rule knows. */
export const ZONES = ['core', 'shared', 'main', 'preload', 'platform', 'engine', 'raster', 'ui', 'app'];

const PAGE_PACKAGES = ['react', 'react-dom', 'immer'];
const NODE_BUILTINS_WITHOUT_PREFIX = ['fs', 'path', 'os', 'child_process', 'crypto', 'http', 'https', 'net', 'url', 'util', 'stream', 'events', 'worker_threads'];

/**
 * Which zones a zone may import from (besides itself), and which packages.
 * `only` narrows a target zone to named modules (paths under src/, without extension).
 */
export const RULES = {
  core: { zones: [], packages: ['immer'] },
  shared: { zones: ['core'], packages: [] },
  main: { zones: ['shared', 'core'], packages: ['electron', 'node:*'] },
  preload: { zones: ['shared', 'core'], packages: ['electron'] },
  platform: { zones: ['core', 'shared'], packages: [] },
  engine: { zones: ['core', 'platform', 'raster'], only: { platform: ['platform/types'], raster: ['raster/api'] }, packages: PAGE_PACKAGES },
  raster: { zones: ['core', 'platform'], only: { platform: ['platform/types'] }, packages: PAGE_PACKAGES },
  ui: { zones: ['core', 'platform', 'app'], only: { platform: ['platform/types'], app: ['app/context'] }, packages: PAGE_PACKAGES },
  app: { zones: ['core', 'shared', 'platform', 'engine', 'raster', 'ui'], packages: PAGE_PACKAGES },
};

/** @param {string} filename absolute @param {string} srcDir absolute @returns {{zone: string, module: string} | null} */
function locate(filename, srcDir) {
  const rel = path.relative(srcDir, filename);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep);
  const zone = parts[0];
  if (zone === undefined || !ZONES.includes(zone)) return null;
  const module = parts.join('/').replace(/\.(tsx?|mts|cts|jsx?|mjs|cjs)$/, '');
  return { zone, module };
}

/** @param {string} name @param {string[]} allowed */
function packageAllowed(name, allowed) {
  if (name.startsWith('node:')) return allowed.includes('node:*');
  const root = name.startsWith('@') ? name.split('/').slice(0, 2).join('/') : name.split('/')[0];
  if (root !== undefined && NODE_BUILTINS_WITHOUT_PREFIX.includes(root)) return false;
  return root !== undefined && allowed.includes(root);
}

/** @type {import('eslint').Rule.RuleModule} */
const boundariesRule = {
  meta: {
    type: 'problem',
    docs: { description: 'The dependency rule of docs/ARCHITECTURE.md section 3' },
    schema: [{ type: 'object', properties: { srcDir: { type: 'string' } }, required: ['srcDir'], additionalProperties: false }],
    messages: {
      zone: "'{{from}}' must not import from '{{to}}' ({{source}}). docs/ARCHITECTURE.md section 3: {{from}} imports {{allowed}}.",
      onlyModule: "'{{from}}' may import from '{{to}}' only {{modules}}, not {{source}} (docs/ARCHITECTURE.md section 3).",
      coreIndex: "Import the core through src/core/index.ts, not {{source}} (docs/ARCHITECTURE.md section 3).",
      pkg: "'{{from}}' must not import the package '{{source}}' (docs/ARCHITECTURE.md section 3). Allowed: {{allowed}}.",
      outside: "'{{from}}' must not import {{source}}: it is outside src/ (docs/ARCHITECTURE.md section 3).",
    },
  },
  create(context) {
    const srcDir = context.options[0].srcDir;
    const here = locate(context.filename, srcDir);
    if (here === null) return {};
    const rule = RULES[here.zone];

    /** @param {import('estree').Node} node @param {unknown} source */
    function check(node, source) {
      if (typeof source !== 'string') return;
      if (!source.startsWith('.')) {
        if (!packageAllowed(source, rule.packages)) {
          context.report({ node, messageId: 'pkg', data: { from: here.zone, source, allowed: rule.packages.length > 0 ? rule.packages.join(', ') : 'none' } });
        }
        return;
      }
      // Styles and other assets beside a component are not modules of another folder.
      const targetFile = path.resolve(path.dirname(context.filename), source.replace(/\?.*$/, ''));
      const target = locate(targetFile, srcDir);
      if (target === null) {
        context.report({ node, messageId: 'outside', data: { from: here.zone, source } });
        return;
      }
      if (target.zone === here.zone) return;
      const allowedText = rule.zones.length > 0 ? `only ${rule.zones.join(', ')}` : 'nothing from other folders';
      if (!rule.zones.includes(target.zone)) {
        context.report({ node, messageId: 'zone', data: { from: here.zone, to: target.zone, source, allowed: allowedText } });
        return;
      }
      if (target.zone === 'core' && target.module !== 'core/index' && target.module !== 'core') {
        context.report({ node, messageId: 'coreIndex', data: { source } });
        return;
      }
      const only = rule.only?.[target.zone];
      if (only !== undefined && !only.includes(target.module)) {
        context.report({ node, messageId: 'onlyModule', data: { from: here.zone, to: target.zone, source, modules: only.map((m) => `src/${m}`).join(', ') } });
      }
    }

    return {
      ImportDeclaration: (node) => check(node, node.source.value),
      ExportNamedDeclaration: (node) => check(node, node.source?.value),
      ExportAllDeclaration: (node) => check(node, node.source.value),
      ImportExpression: (node) => check(node, node.source.type === 'Literal' ? node.source.value : undefined),
      // `import x = require('...')` and plain require() in TypeScript sources.
      TSImportEqualsDeclaration(node) {
        if (node.moduleReference?.type === 'TSExternalModuleReference') check(node, node.moduleReference.expression?.value);
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require' && node.arguments[0]?.type === 'Literal') check(node, node.arguments[0].value);
      },
    };
  },
};

/** @type {import('eslint').Rule.RuleModule} */
const nativeApiRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Only src/platform/electron.ts knows about window.ptkNative' },
    schema: [],
    messages: {
      native: 'Only src/platform/electron.ts may touch window.ptkNative (docs/ARCHITECTURE.md section 3). Use the Platform interface.',
    },
  },
  create(context) {
    const report = (/** @type {import('estree').Node} */ node) => context.report({ node, messageId: 'native' });
    return {
      Identifier(node) {
        if (node.name === 'ptkNative' || node.name === 'NATIVE_API_KEY') report(node);
      },
      Literal(node) {
        if (node.value === 'ptkNative') report(node);
      },
    };
  },
};

export default {
  meta: { name: 'ptk-boundaries' },
  rules: { imports: boundariesRule, 'native-api': nativeApiRule },
};
