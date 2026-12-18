// Generates the synthetic test drawings and their truth files into fixtures/generated/
// (git-ignored):
//   npm run fixtures                    all 31 fixtures, about a minute
//   npm run fixtures -- --quick         only the small ones
//   npm run fixtures -- --only NAME     one fixture
//
// The generator is Python (tools/fixtures/generate.py) and needs its own pinned environment
// and a few external tools; tools/fixtures/README.md, "Quick start", says how to set it up.
// This script only finds that environment and runs the generator with it. PTK_FIXTURES_PYTHON
// names another Python to use (for a shared environment outside this checkout).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from './paths.mjs';

const venv = path.join(repoRoot, 'tools', 'fixtures', '.venv');
const candidates = [process.env.PTK_FIXTURES_PYTHON, path.join(venv, 'bin', 'python'), path.join(venv, 'Scripts', 'python.exe')].filter((p) => p !== undefined && p !== '');
const python = candidates.find((p) => existsSync(p));
if (python === undefined) {
  console.error(
    'The Python environment of the fixture generator is not set up.\n' +
      'Once:  python3.13 -m venv tools/fixtures/.venv\n' +
      '       tools/fixtures/.venv/bin/pip install -r tools/fixtures/requirements.txt\n' +
      'and the external tools named in tools/fixtures/README.md. Or set PTK_FIXTURES_PYTHON to a Python that has them.',
  );
  process.exit(1);
}
const result = spawnSync(python, [path.join(repoRoot, 'tools', 'fixtures', 'generate.py'), ...process.argv.slice(2)], { cwd: repoRoot, stdio: 'inherit' });
process.exit(result.status ?? 1);
