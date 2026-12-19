// The Vite side of the pdf.js files the program ships (docs/ARCHITECTURE.md section 8.10):
// a plugin that, when a page build has been written, copies them into `<rendererDir>/pdfjs/`
// and writes their manifest (scripts/pdfjs-assets.mjs), with the worker bundles and the
// canary PDF of that build listed in it. The start-up self-test of the raster worker
// (8.11 Q1) checks every listed file by size and SHA-256.
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { writePdfjsAssets } from './pdfjs-assets.mjs';

/** The raster worker bundle, the parse-worker script and the canary PDF, as Vite names them. */
const LISTED = /^(?:[A-Za-z]*Worker-[^.]+\.js|canary-[^.]+\.pdf)$/;

/**
 * The files of a build that the manifest lists besides pdf.js's own: paths relative to
 * `rendererDir`, with forward slashes, sorted.
 *
 * @param {string} rendererDir  the built page folder
 * @param {readonly string[]} [assetFolders]  folders below it that hold built assets
 * @returns {string[]}
 */
export function listedBuildFiles(rendererDir, assetFolders = ['assets']) {
  /** @type {string[]} */
  const out = [];
  for (const folder of assetFolders) {
    const dir = path.join(rendererDir, ...folder.split('/'));
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) if (LISTED.test(name)) out.push(`${folder}/${name}`);
  }
  return out.sort();
}

/**
 * @param {object} options
 * @param {string} options.rendererDir  the built page folder (served as app://renderer/)
 * @returns {import('vite').Plugin}
 */
export function pdfjsAssetsPlugin({ rendererDir }) {
  return {
    name: 'ptk-pdfjs-assets',
    apply: 'build',
    async closeBundle() {
      const assets = await writePdfjsAssets({ rendererDir, extraFiles: listedBuildFiles(rendererDir) });
      console.log(`pdf.js ${assets.pdfjsVersion}: ${String(assets.files)} files, ${(assets.bytes / 1048576).toFixed(1)} MB, listed in ${path.relative(process.cwd(), assets.manifestFile)}`);
    },
  };
}
