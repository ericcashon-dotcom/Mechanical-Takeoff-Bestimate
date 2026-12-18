// Packages the built program for Windows x64: a per-user NSIS installer and a zip.
//   npm run dist:win                  (builds the program and the icon first)
//   node scripts/dist-win.mjs --dir   (only the unpacked folder: a quick check of what is packaged)
//
// Works on Windows and, with Wine installed for the NSIS step, on Linux. Nothing is signed,
// published or set up for updates.
//
// The script does not trust electron-builder's exit alone:
//  - both files must exist and be of a believable size (a failed installer build can leave
//    a small file with the installer's name behind);
//  - app.asar must hold the built program and package.json and NOTHING else (a wrong
//    `files` list makes electron-builder package the whole checkout without a word).
import { existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import builder from 'electron-builder';
import { built, outDir, releaseDir, repoRoot } from './paths.mjs';

const dirOnly = process.argv.includes('--dir');
const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const installer = path.join(releaseDir, `Pipe-Takeoff-Setup-${pkg.version}-x64.exe`);
const zip = path.join(releaseDir, `Pipe-Takeoff-${pkg.version}-win-x64.zip`);
const unpacked = path.join(releaseDir, 'win-unpacked');

for (const needed of [built.main, built.preload, built.rendererIndex, path.join(repoRoot, 'build', 'icon.ico')]) {
  if (!existsSync(needed)) {
    console.error(`Missing ${needed}. Run: npm run build && npm run icon`);
    process.exit(1);
  }
}

// Stale output must never be mistaken for the result of this run.
rmSync(installer, { force: true });
rmSync(zip, { force: true });
rmSync(unpacked, { recursive: true, force: true });

process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
// Electron-builder starts helper programs that refuse the flags the build container puts here.
delete process.env.NODE_OPTIONS;
if (process.platform === 'linux') {
  // Wine wants the per-user runtime folder to exist.
  const uid = process.getuid?.() ?? 0;
  const runtimeDir = process.env.XDG_RUNTIME_DIR ?? `/run/user/${String(uid)}`;
  try {
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    process.env.XDG_RUNTIME_DIR = runtimeDir;
  } catch {
    // Not fatal: Wine falls back to its own folder.
  }
}

// The packaged files are named relative to the checkout; a build folder moved with
// PTK_OUT_DIR is packaged from where it is, and the program's entry follows it.
const outRel = path.relative(repoRoot, outDir).split(path.sep).join('/');
const mainRel = path.relative(repoRoot, built.main).split(path.sep).join('/');
if (outRel === '' || outRel.startsWith('..') || path.isAbsolute(outRel)) {
  console.error(`PTK_OUT_DIR must be a folder inside the checkout to be packaged (it is ${outDir}).`);
  process.exit(1);
}

/** Every file path inside an asar archive, read from its header (a size-prefixed JSON tree). */
function asarFiles(file) {
  const fd = openSync(file, 'r');
  try {
    const sizes = Buffer.alloc(16);
    readSync(fd, sizes, 0, 16, 0);
    const jsonLength = sizes.readUInt32LE(12);
    const json = Buffer.alloc(jsonLength);
    readSync(fd, json, 0, jsonLength, 16);
    const out = [];
    const walk = (node, prefix) => {
      for (const [name, child] of Object.entries(node.files ?? {})) {
        const full = prefix === '' ? name : `${prefix}/${name}`;
        if (child.files !== undefined) walk(child, full);
        else out.push(full);
      }
    };
    walk(JSON.parse(json.toString('utf8')), '');
    return out;
  } finally {
    closeSync(fd);
  }
}

const t0 = Date.now();
try {
  await builder.build({
    targets: builder.Platform.WINDOWS.createTarget(dirOnly ? ['dir'] : ['nsis', 'zip'], builder.Arch.x64),
    projectDir: repoRoot,
    publish: 'never',
    config: {
      extends: 'build/electron-builder.yml',
      directories: { output: releaseDir },
      files: [`${outRel}/**/*`, 'package.json', `!${outRel}/**/*.map`],
      extraMetadata: { main: mainRel },
    },
  });
} catch (err) {
  console.error(`electron-builder failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  console.error('No installer was produced.');
  process.exit(1);
}

let ok = true;

// What is inside the package.
const asar = path.join(unpacked, 'resources', 'app.asar');
if (!existsSync(asar)) {
  console.error(`${asar} is missing.`);
  ok = false;
} else {
  const files = asarFiles(asar);
  const strangers = files.filter((file) => file !== 'package.json' && !file.startsWith(`${outRel}/`));
  const maps = files.filter((file) => file.endsWith('.map'));
  console.log(`app.asar holds ${String(files.length)} files`);
  for (const needed of [mainRel, path.relative(repoRoot, built.preload).split(path.sep).join('/'), path.relative(repoRoot, built.rendererIndex).split(path.sep).join('/'), 'package.json']) {
    if (!files.includes(needed)) {
      console.error(`app.asar does not hold ${needed}.`);
      ok = false;
    }
  }
  if (strangers.length > 0 || maps.length > 0) {
    console.error(`app.asar holds ${String(strangers.length + maps.length)} file(s) that do not belong in the program, for example: ${[...strangers, ...maps].slice(0, 8).join(', ')}`);
    ok = false;
  }
}

for (const file of dirOnly ? [] : [installer, zip]) {
  if (!existsSync(file)) {
    console.error(`electron-builder ended without error but ${file} is missing.`);
    ok = false;
    continue;
  }
  const bytes = statSync(file).size;
  console.log(`${path.relative(repoRoot, file)}  ${(bytes / 1024 / 1024).toFixed(1)} MB (${String(bytes)} bytes)`);
  // A real package holds Electron itself; anything this small is a leftover of a failed step.
  if (bytes < 20 * 1024 * 1024) {
    console.error(`${file} is far too small to be a real package.`);
    ok = false;
  }
}
console.log(`packaged in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (!ok) console.error('The package is NOT good. See the lines above.');
process.exit(ok ? 0 : 1);
