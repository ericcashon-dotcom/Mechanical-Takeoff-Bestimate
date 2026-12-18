// Copies the pdf.js files the program ships into a built page folder and writes their
// manifest (docs/ARCHITECTURE.md section 8.10, "Shipped files" and "Asset manifest").
//
//   <rendererDir>/pdfjs/pdf.worker.mjs       pdf.js's parse worker, as published (its own file)
//   <rendererDir>/pdfjs/wasm/                jbig2.wasm, openjpeg.wasm, qcms_bg.wasm and the two *_nowasm_fallback.js
//   <rendererDir>/pdfjs/cmaps/               the packed CMaps
//   <rendererDir>/pdfjs/standard_fonts/      the standard 14 font substitutes
//   <rendererDir>/pdfjs/iccs/                the CMYK profile
//   <rendererDir>/pdfjs/assets.json          path, size and SHA-256 of every file above, and of
//                                            the extra files the caller names (the raster worker
//                                            bundle and the parse-worker script)
//
// build/pdf.mjs is not copied: it is bundled into the raster worker by Vite.
// Not shipped (8.10): pdf.sandbox.mjs, pdf.renderer.mjs, wasm/quickjs-eval.*, web/, legacy/,
// image_decoders/. The licence texts that sit next to the shipped files are copied with
// them, except the QuickJS ones, whose code is not shipped.
//
// Used today by the Stage 1a gate (scripts/build-gate.mjs). The product build calls it when
// the raster pipeline is built (docs/PLAN.md 1b), with its own worker bundles as `extraFiles`.
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

export const PDFJS_ASSETS_SCHEMA = 'pipe-takeoff.pdfjs-assets/1';
export const PDFJS_DIR_NAME = 'pdfjs';
export const PDFJS_MANIFEST_NAME = 'assets.json';

/** Files of pdfjs-dist/wasm that are not shipped: the PDF script sandbox (no script from a PDF ever runs). */
const WASM_NOT_SHIPPED = /^(quickjs-eval\.|LICENSE_QUICKJS$|LICENSE_PDFJS_QUICKJS$)/;

/** The folder of the installed pdfjs-dist package and its version. */
export function pdfjsPackage() {
  const require = createRequire(import.meta.url);
  const pkgFile = require.resolve('pdfjs-dist/package.json');
  /** @type {{ version: string }} */
  const pkg = require('pdfjs-dist/package.json');
  return { dir: path.dirname(pkgFile), version: pkg.version };
}

/** @param {string} dir @returns {Promise<string[]>} every file below `dir`, as paths relative to it with forward slashes, sorted */
async function listFiles(dir) {
  /** @type {string[]} */
  const out = [];
  /** @param {string} rel */
  const walk = async (rel) => {
    for (const entry of await readdir(path.join(dir, rel), { withFileTypes: true })) {
      const next = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) await walk(next);
      else if (entry.isFile()) out.push(next);
    }
  };
  await walk('');
  return out.sort();
}

/** @param {string} file */
async function describe(file) {
  const bytes = await readFile(file);
  return { bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') };
}

/**
 * Copies the shipped pdf.js files into `<rendererDir>/pdfjs/` and writes `assets.json`.
 *
 * @param {object} options
 * @param {string} options.rendererDir   the built page folder (served as app://renderer/)
 * @param {readonly string[]} [options.extraFiles]  more files to list, as paths relative to
 *        `rendererDir` with forward slashes (worker bundles); each must exist
 * @returns {Promise<{ dir: string, manifestFile: string, pdfjsVersion: string, files: number, bytes: number }>}
 */
export async function writePdfjsAssets({ rendererDir, extraFiles = [] }) {
  const { dir: pkgDir, version } = pdfjsPackage();
  const dest = path.join(rendererDir, PDFJS_DIR_NAME);
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });

  await cp(path.join(pkgDir, 'build', 'pdf.worker.mjs'), path.join(dest, 'pdf.worker.mjs'));
  await cp(path.join(pkgDir, 'LICENSE'), path.join(dest, 'LICENSE'));
  for (const folder of ['wasm', 'cmaps', 'standard_fonts', 'iccs']) {
    await cp(path.join(pkgDir, folder), path.join(dest, folder), {
      recursive: true,
      filter: (source) => !(folder === 'wasm' && WASM_NOT_SHIPPED.test(path.basename(source))),
    });
  }

  // What must be there, by name: a pdf.js upgrade that renames a decoder fails the build here.
  for (const name of ['wasm/jbig2.wasm', 'wasm/openjpeg.wasm', 'wasm/qcms_bg.wasm', 'wasm/jbig2_nowasm_fallback.js', 'wasm/openjpeg_nowasm_fallback.js', 'pdf.worker.mjs']) {
    await stat(path.join(dest, name));
  }

  const files = [];
  let total = 0;
  for (const rel of await listFiles(dest)) {
    const info = await describe(path.join(dest, rel));
    files.push({ path: `${PDFJS_DIR_NAME}/${rel}`, ...info });
    total += info.bytes;
  }
  for (const rel of extraFiles) {
    const info = await describe(path.join(rendererDir, rel));
    files.push({ path: rel, ...info });
    total += info.bytes;
  }

  const manifestFile = path.join(dest, PDFJS_MANIFEST_NAME);
  await writeFile(manifestFile, `${JSON.stringify({ schema: PDFJS_ASSETS_SCHEMA, pdfjsVersion: version, files }, null, 1)}\n`);
  return { dir: dest, manifestFile, pdfjsVersion: version, files: files.length, bytes: total };
}
